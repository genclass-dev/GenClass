// The samples in the docs against the code, so that they cannot go stale: every ts, tsx and js block is type-checked
// against the source of our packages, every `rt.x` and `GenClass.x` in a text is a member that exists, a block that lists
// a type names the members the type has, and a command is shown with flags it takes.
//
// Two kinds of blocks, told apart by the word after the language (GitHub and npm colour both the same):
//
//   ```ts              a sample: it must compile as it stands. What it imports, later samples on the page may use.
//   ```ts reference    signatures and types to look up, not a program: only names are checked.
//
// The reader's own names (their logger, their cart) are in STANDINS. Add one only for a name that is clearly the
// reader's; a name of ours that a page never imports is a mistake in the page.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Records of what was, kept as they were written: a log of changes, measurements and listings of other sites. */
const HISTORY = /(^|\/)(CHANGELOG|RESULTS)\.md$/;

const inFolder = (dir: string): string[] => readdirSync(join(ROOT, dir)).filter((f) => f.endsWith(".md")).map((f) => `${dir}/${f}`);
const PAGES = [
  "README.md", "FAQ.md", "llms-install.md", "docs/github-app/README.md", "templates/README.md", "packages/runtime/src/model/README.md",
  ...inFolder("docs/runtime"),
  ...["packages", "templates"].flatMap((d) => readdirSync(join(ROOT, d), { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => inFolder(`${d}/${e.name}`))),
].filter((f) => !HISTORY.test(f));

interface Block { page: string; line: number; lang: string; reference: boolean; code: string }

/** The fenced blocks of a page. One inside a list is indented; the indent is taken off. */
function blocks(page: string): Block[] {
  const out: Block[] = [];
  let open: { fence: string; indent: number; block: Block; lines: string[] } | null = null;
  readFileSync(join(ROOT, page), "utf8").split("\n").forEach((line, i) => {
    const m = /^(\s*)(`{3,})\s*(\S*)\s*(.*)$/.exec(line);
    if (open && m && m[2].length >= open.fence.length && !m[3]) {
      out.push({ ...open.block, code: open.lines.join("\n") });
      open = null;
    } else if (open) open.lines.push(line.slice(Math.min(open.indent, line.search(/\S|$/))));
    else if (m) open = { fence: m[2], indent: m[1].length, lines: [], block: { page, line: i + 1, lang: m[3], reference: m[4].trim() === "reference", code: "" } };
  });
  return out;
}

const CODE = new Set(["ts", "tsx", "js", "jsx"]);
const all = PAGES.flatMap(blocks).filter((b) => CODE.has(b.lang));
const samples = all.filter((b) => !b.reference);
const references = all.filter((b) => b.reference);

/** What stands for the reader's own code, for what their tools add, and for packages that are not installed here. */
const STANDINS = `
interface Item { id: string }
interface Cart { items: Item[] }
declare const item: Item, q: string, input: HTMLInputElement, jsonText: string;
declare const api: { search(q: string): Promise<Item[]> };
declare const profile: { set(v: unknown): void };
declare const settings: { theme: string; setTheme(t: string): void };
declare const myLogger: { info(...a: unknown[]): void };
declare const clock: import("@genclass/runtime").Clock, decider: import("@genclass/runtime").DecisionProvider;
declare function loadCart(): Promise<void>;
declare function startSync(): void;
declare function onlineUsers(): number;
declare function showReloadBanner(): void;
declare const express: { json(o?: { type?: string }): unknown };
declare const app: { post(path: string, parse: unknown, answer: (req: any, res: any) => void): void; use(onError: (err: unknown, req: any, res: any, next: (err?: unknown) => void) => void): void };
declare const order: Item, cart: Cart;
declare function chargeCard(order: Item): Promise<void>;
declare function priceCart(cart: Cart): Promise<number>;
declare function exportAll(): Promise<void>;
declare const Sentry: { init(o: { dsn: string }): void };
declare const reducer: (s: { cart: Cart } | undefined, a: { type: string }) => { cart: Cart };

interface ImportMeta { env: { DEV: boolean; PROD: boolean }; dev: boolean }
declare function defineNuxtPlugin(setup: () => void): unknown;
declare function defineNuxtConfig(c: { modules?: string[]; genclass?: import("@genclass/nuxt").ModuleOptions }): unknown;
declare module "next" {
  interface NextConfig { env?: Record<string, string | undefined> }
  interface Metadata { title?: string; other?: Record<string, string> }
}
declare module "pg" { const pg: { Pool: new () => { query(sql: string): Promise<unknown> } }; export default pg }
declare module "@angular/core" { function isDevMode(): boolean }
declare module "@reduxjs/toolkit" {
  import type { Reducer, Store, StoreEnhancer } from "redux";
  function configureStore<S>(o: { reducer: Reducer<S, any>; enhancers?: (e: () => StoreEnhancer[]) => StoreEnhancer[] }): Store<S>;
}
`;

/** A sample may start with one entry of a config file ("genclass: { ... }"), up to a blank line: the config, by its first word. */
const PLAYWRIGHT = 'import("@playwright/test").PlaywrightTestConfig<{ genclass: import("@genclass/playwright/fixture").GenClassOptions }>';
const ENTRIES: Record<string, string> = { use: PLAYWRIGHT, reporter: PLAYWRIGHT, genclass: "Parameters<typeof defineNuxtConfig>[0]", integrations: "{ integrations: unknown[] }" };

let program: ts.Program;
let checker: ts.TypeChecker;
const fileOf = new Map<Block, string>();

/** Where the source of each entry of our packages can be: "@genclass/runtime/react" is src/adapters/react.ts. */
function sourcePaths(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  // node first: where two packages export a type of the same name, the pages of docs/runtime mean the runtime's
  for (const dir of ["node", "runtime", "playwright", "nuxt", "astro"]) {
    const pkg = JSON.parse(readFileSync(join(ROOT, "packages", dir, "package.json"), "utf8")) as { name: string; exports: Record<string, string | { types?: string; import?: { types?: string } }> };
    for (const [entry, to] of Object.entries(pkg.exports)) {
      const types = typeof to === "string" ? undefined : (to.types ?? to.import?.types);
      if (!types) continue;
      const src = join(ROOT, "packages", dir, types.replace("./dist/", "src/").replace(/\.d\.m?ts$/, ""));
      out[pkg.name + entry.slice(1)] = [`${src}.ts`, `${src}.tsx`, `${src}/index.ts`];
    }
  }
  return out;
}

const topLevel = (sf: ts.SourceFile): Set<string> => {
  const names = new Set<string>();
  const add = (n: ts.BindingName | undefined): void => {
    if (!n) return;
    if (ts.isIdentifier(n)) names.add(n.text);
    else for (const e of n.elements) if (ts.isBindingElement(e)) add(e.name);
  };
  for (const s of sf.statements) {
    if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) add(d.name);
    else if (ts.isImportDeclaration(s)) for (const [n] of imports(s)) names.add(n);
    else if ((ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) && s.name) names.add(s.name.text);
  }
  return names;
};

/** The names an import brings, each with the import that brings that one name. */
function imports(s: ts.ImportDeclaration): [string, string][] {
  const from = s.moduleSpecifier.getText();
  const c = s.importClause;
  const out: [string, string][] = [];
  if (c?.name) out.push([c.name.text, `import ${c.name.text} from ${from};`]);
  if (c?.namedBindings && ts.isNamedImports(c.namedBindings)) for (const e of c.namedBindings.elements) out.push([e.name.text, `import { ${e.getText()} } from ${from};`]);
  return out;
}

beforeAll(() => {
  const files = new Map<string, string>([[join(ROOT, "docs-check/standins.d.ts"), STANDINS]]);
  const carried = new Map<string, Map<string, string>>();
  for (const b of samples) {
    const name = join(ROOT, "docs-check", `${b.page.replace(/[/.]/g, "_")}_${b.line}.${b.lang === "js" ? "ts" : b.lang === "jsx" ? "tsx" : b.lang}`);
    const sf = ts.createSourceFile(name, b.code, ts.ScriptTarget.ES2022, true);
    const own = topLevel(sf);
    const page = carried.get(b.page) ?? new Map<string, string>();
    carried.set(b.page, page);
    const used = new Set<string>();
    const walk = (n: ts.Node): void => { if (ts.isIdentifier(n)) used.add(n.text); ts.forEachChild(n, walk); };
    walk(sf);
    // after the sample, so that a line in a message is a line of the block
    const tail = [...page].filter(([n]) => used.has(n) && !own.has(n)).map(([, line]) => line);
    if (used.has("rt") && !own.has("rt")) tail.push('declare const rt: import("@genclass/runtime").Runtime;');
    if (b.lang.startsWith("js") && used.has("window")) tail.push("declare const window: any;"); // JavaScript may add to it
    const entry = ENTRIES[/^(?:\s|\/\/.*\n)*(\w+): /.exec(b.code)?.[1] ?? ""];
    files.set(name, `${entry ? b.code.replace(/^.*?(?=\n\n|$(?!\n))/s, (c) => `const config: ${entry} = { ${c} };`) : b.code}\n${tail.join("\n")}\nexport {};\n`);
    fileOf.set(b, name);
    for (const s of sf.statements) if (ts.isImportDeclaration(s)) for (const [n, line] of imports(s)) page.set(n, line);
  }
  const options: ts.CompilerOptions = {
    strict: true, noEmit: true, skipLibCheck: true, allowImportingTsExtensions: true,
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: ["node"],
    paths: sourcePaths(),
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  host.getSourceFile = (f, v) => (files.has(f) ? ts.createSourceFile(f, files.get(f)!, v, true) : getSourceFile(f, v));
  host.fileExists = (f) => files.has(f) || fileExists(f);
  host.readFile = (f) => files.get(f) ?? readFile(f);
  host.getCurrentDirectory = () => ROOT;
  program = ts.createProgram([...files.keys()], options, host);
  checker = program.getTypeChecker();
}, 60_000);

/** What the compiler says about a sample, each as "page:line message". */
function errors(b: Block): string[] {
  const sf = program.getSourceFile(fileOf.get(b)!)!;
  return [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)].map((d) => {
    const at = sf.getLineAndCharacterOfPosition(d.start ?? 0).line;
    return `${b.page}:${b.line + 1 + at} ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`;
  });
}

describe("the samples in the docs", () => {
  it("there are samples to check, and the pages are the ones readers open", () => {
    expect(samples.length).toBeGreaterThan(50);
    expect(PAGES).toContain("packages/runtime/README.md");
  });

  it.each([...new Set(samples.map((b) => b.page))])("%s: every sample compiles", (page) => {
    expect(samples.filter((b) => b.page === page).flatMap(errors)).toEqual([]);
  });
});

/** The members a type shows, by path: "model", "model.engine". A union shows those of all its parts. */
function shown(node: ts.Node, at = "", out = new Map<string, number>()): Map<string, number> {
  ts.forEachChild(node, (n) => {
    if ((ts.isPropertySignature(n) || ts.isMethodSignature(n)) && (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name))) {
      const path = at + n.name.text;
      out.set(path, n.name.getStart());
      if (ts.isPropertySignature(n) && n.type) shown(n.type, `${path}.`, out);
    } else if (!ts.isParameter(n) && !ts.isMethodSignature(n)) shown(n, at, out);
  });
  return out;
}

/** The type at a member path of an exported type, or null when there is no such member. */
function parts(t: ts.Type): ts.Type[] {
  if (t.isUnion()) return t.types.flatMap(parts);
  const element = checker.getIndexTypeOfType(t, ts.IndexKind.Number);
  return element && checker.isArrayType(t) ? parts(element) : t.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection) ? [t] : [];
}
function member(t: ts.Type, path: string): ts.Type | null {
  let now = [t];
  for (const name of path.split(".")) {
    const next = now.flatMap(parts).flatMap((p) => {
      const prop = checker.getPropertyOfType(p, name);
      return prop ? [checker.getTypeOfSymbol(prop)] : [];
    });
    if (!next.length) return null;
    now = next;
  }
  return now[0];
}

/** Every type our packages export, from all their entries. */
function exported(): Map<string, ts.Type> {
  const out = new Map<string, ts.Type>();
  for (const at of Object.values(sourcePaths())) {
    const sf = at.map((f) => program.getSourceFile(f)).find(Boolean);
    const mod = sf && checker.getSymbolAtLocation(sf);
    for (const e of mod ? checker.getExportsOfModule(mod) : []) {
      const symbol = e.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(e) : e;
      if (symbol.flags & ts.SymbolFlags.Type) out.set(e.name, checker.getDeclaredTypeOfSymbol(symbol));
    }
  }
  return out;
}

describe("the types and members the docs list", () => {
  it("a listed type has every member the text gives it", () => {
    const types = exported();
    const wrong: string[] = [];
    for (const b of references) {
      const sf = ts.createSourceFile("reference.ts", b.code, ts.ScriptTarget.ES2022, true);
      for (const s of sf.statements) {
        if (!ts.isInterfaceDeclaration(s) && !ts.isTypeAliasDeclaration(s)) continue;
        const type = types.get(s.name.text);
        const line = (pos: number): string => `${b.page}:${b.line + 1 + sf.getLineAndCharacterOfPosition(pos).line}`;
        if (!type) wrong.push(`${line(s.name.getStart())} ${s.name.text} is not exported`);
        else for (const [path, pos] of shown(s)) if (!member(type, path)) wrong.push(`${line(pos)} ${s.name.text}.${path} does not exist`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("API.md lists every option of InitOptions and every member of Runtime", () => {
    const types = exported();
    const page = readFileSync(join(ROOT, "docs/runtime/API.md"), "utf8");
    const options = new Set(references.filter((b) => b.page === "docs/runtime/API.md").flatMap((b) => {
      const sf = ts.createSourceFile("reference.ts", b.code, ts.ScriptTarget.ES2022, true);
      return sf.statements.filter((s) => ts.isInterfaceDeclaration(s) && s.name.text === "InitOptions").flatMap((s) => [...shown(s).keys()]);
    }));
    expect(checker.getPropertiesOfType(types.get("InitOptions")!).map((p) => p.name).filter((n) => !options.has(n))).toEqual([]);
    expect(checker.getPropertiesOfType(types.get("Runtime")!).map((p) => p.name).filter((n) => !new RegExp(`\\b(rt|runtime)\\.${n}\\b`).test(page))).toEqual([]);
  });

  it("no text names a member of the runtime or of GenClass that is not there", () => {
    const runtime = exported().get("Runtime")!;
    const facade = program.getSourceFile(sourcePaths()["@genclass/runtime"][0])!;
    const symbol = checker.getExportsOfModule(checker.getSymbolAtLocation(facade)!).find((e) => e.name === "GenClass")!;
    const has = { rt: runtime, runtime, GenClass: checker.getTypeOfSymbol(symbol) };
    // the script tag's global has this one; the others are internal, or a name the page says was not taken
    const known = new Set(["GenClass.createRuntime", "rt.selfStorage", "rt.vis", "rt.resetBreaker"]);
    const wrong: string[] = [];
    for (const page of PAGES) {
      readFileSync(join(ROOT, page), "utf8").split("\n").forEach((text, i) => {
        // "GenClass.dev" is an address and "rt.py" a file; `runtime.x` counts when it is called ("runtime" is also a
        // field of what telemetry sends)
        for (const m of text.matchAll(/(?<![\w@/.-])(?:(rt|GenClass)\.([a-zA-Z]\w*)(?![\w/-])|(runtime)\??\.([a-zA-Z]\w*)(?=[\w?.]*\())/g)) {
          const [of, name] = m[1] ? [m[1], m[2]] : [m[3], m[4]];
          if (!/^(dev|py)$/.test(name) && !known.has(`${of}.${name}`) && !checker.getPropertyOfType(has[of as keyof typeof has], name)) wrong.push(`${page}:${i + 1} ${m[0]}`);
        }
      });
    }
    expect(wrong).toEqual([]);
  });
});

describe("the commands in the docs", () => {
  /** The code of a command, where its flags are read and explained. `genclass` hands some commands to the runtime's. */
  const code = (...dirs: string[]): string => dirs.flatMap((d) => (readdirSync(join(ROOT, d), { recursive: true }) as string[]).filter((f) => /\.(mjs|ts)$/.test(f)).map((f) => readFileSync(join(ROOT, d, f), "utf8"))).join("\n");
  const runtime = code("packages/runtime/bin");
  const COMMANDS: [RegExp, string][] = [
    [/^(npx (-y )?@genclass\/runtime(@\S+)?|(npx )?genclass-runtime) /, runtime],
    [/^(npx (-y )?)?genclass(@\S+)? /, runtime + code("packages/cli/src")],
    [/^(npx (-y )?@genclass\/mcp(@\S+)?|genclass-mcp) /, code("packages/mcp/src")],
    [/^(npx -p @genclass\/playwright )?genclass-playwright-/, code("packages/playwright/src", "packages/playwright/bin")],
  ];

  it("every flag a command is shown with is one it has", () => {
    const wrong: string[] = [];
    let seen = 0;
    for (const page of PAGES) {
      readFileSync(join(ROOT, page), "utf8").split("\n").forEach((line, i) => {
        // a line of a shell block, or a command between backticks; what follows " -- " or " # " is not the command's
        for (const part of [line.trim(), ...[...line.matchAll(/`([^`]+)`/g)].map((m) => m[1])]) {
          const source = COMMANDS.find(([re]) => re.test(part))?.[1];
          if (!source) continue;
          for (const [, flag] of part.split(/ (?:--|#|&&|\|) /)[0].matchAll(/(?<=[\s[(|])--([a-z][a-z-]*)/g)) {
            seen++;
            if (!new RegExp(`--${flag}(?![\\w-])`).test(source)) wrong.push(`${page}:${i + 1} ${part} (--${flag})`);
          }
        }
      });
    }
    expect(seen).toBeGreaterThan(50);
    expect(wrong).toEqual([]);
  });
});
