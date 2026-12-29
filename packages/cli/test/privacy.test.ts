// genclass privacy (src/privacy.mjs) and the reader of GenClass's options under it (src/options.mjs): what is on is
// said, what cannot be read is never said to be off, and the field list is TELEMETRY.md's.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { inspectProject } from "../../runtime/bin/lib/init.mjs";
import { BUILD } from "../src/assets.mjs";
import { run } from "../src/cli.mjs";
import { readFileText, readOptions, UNREAD } from "../src/options.mjs";
import { privacy, privacyReport, SITUATION_CONTENTS, TELEMETRY_FIELDS } from "../src/privacy.mjs";
import { isolate, printed, tempDir, TOKEN, viteApp, write } from "./helpers.js";

isolate();

const AUTO = 'import "../genclass.config"; // genclass:init\nimport "@genclass/runtime/auto"; // genclass:init\n';
/** A Vite app with GenClass as setup writes it, its options file replaced by `config`. */
function app(config: string | null = `globalThis.GENCLASS_CONFIG = { token: "${TOKEN}", analytics: true, watch: true };\n`, files: Record<string, string> = {}, version = "1.0.0"): string {
  const dir = tempDir();
  viteApp(dir, { dependencies: { react: "^19.0.0", "@genclass/runtime": `^${version}` } });
  write(dir, { "src/main.jsx": `${AUTO}import { createRoot } from "react-dom/client";\n`, "node_modules/@genclass/runtime/package.json": JSON.stringify({ name: "@genclass/runtime", version }), ...(config === null ? {} : { "genclass.config.js": config }), ...files });
  return dir;
}
const report = (dir: string) => privacyReport(inspectProject({ cwd: dir }));
const states = (dir: string) => Object.fromEntries(report(dir).sends.map((s: { id: string; state: string }) => [s.id, s.state]));
const flat = (s: string) => s.replace(/\s+/g, " ");
const opts = (config: string, main = AUTO) => readOptions(inspectProject({ cwd: app(config, { "src/main.jsx": main }) })).opts as Record<string, unknown>;

/**
 * Every field TELEMETRY.md lists, by event: the batch envelope's keys, what every event has, the event table's
 * fields column, and each `#### \`x\` event` section's **Fields:** list (with the interactions event's visits and
 * navigation paths). A name is a backticked word outside parentheses, so a value or a sub-field is not one.
 */
function telemetryFields(md: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (event: string, names: string[]) => {
    const set = out.get(event) ?? new Set<string>();
    for (const n of names) set.add(n);
    out.set(event, set);
  };
  const top = (s: string) => {
    const names: string[] = [];
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "(") depth++;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      else if (ch === "`") {
        const e = s.indexOf("`", i + 1);
        if (e < 0) break;
        if (depth === 0) names.push(s.slice(i + 1, e).replace(/:.*$/, "").trim());
        i = e;
      }
    }
    return names.filter((n) => /^[A-Za-z][\w.]*$/.test(n));
  };
  const lines = md.split("\n");
  // the envelope: the keys of the jsonc block under "### Batch envelope"
  const env = lines.findIndex((l) => l.startsWith("### Batch envelope"));
  const open = lines.findIndex((l, i) => i > env && l.startsWith("```"));
  for (let i = open + 1; i < lines.length && !lines[i]!.startsWith("```"); i++) {
    const m = /^\s*"(\w+)":/.exec(lines[i]!);
    if (m) add("batch", [m[1]!]);
  }
  // what every event has, and the table of event types that follows it
  const every = lines.findIndex((l) => l.startsWith("Every event has"));
  add("every event", top(lines[every]!));
  for (let i = every + 1; i < lines.length; i++) {
    const l = lines[i]!;
    if (!l.startsWith("|")) {
      if (i > every + 2) break;
      continue;
    }
    const cells = l.split("|").map((c) => c.trim());
    const name = /^`([\w-]+)`$/.exec(cells[1] ?? "")?.[1];
    // the header row ("| `t` | when | fields |") names no field
    if (name && !/^see\b/.test(cells[3] ?? "") && top(cells[3] ?? "").length) add(name, top(cells[3] ?? ""));
  }
  // the event sections' bullet lists
  const bullets = (from: number) => {
    const items: string[] = [];
    for (let i = from; i < lines.length; i++) {
      const l = lines[i]!;
      if (l.startsWith("- ")) items.push(l.slice(2));
      else if (/^ {2}\S/.test(l) && items.length) items[items.length - 1] += ` ${l.trim()}`;
      // before the first bullet: the label's own lines (a link on the next line) and blank lines; a heading ends it
      else if (items.length || /^(#|\*\*)/.test(l)) break;
    }
    return items;
  };
  // a field whose bullet lists its own fields: "- `device` (`webgpu` available, `cores`, `memoryGB` (...), ...)" is
  // device.webgpu, device.cores, ... (a list of values, "(`local` / `custom` / `off`)", is not)
  const nested = (b: string): string[] => {
    const m = /^`([A-Za-z][\w.]*)` \(/.exec(b);
    if (!m) return [];
    let depth = 0;
    let end = -1;
    for (let i = m[0].length - 1; i < b.length; i++) {
      if (b[i] === "(") depth++;
      else if (b[i] === ")" && --depth === 0) {
        end = i;
        break;
      }
    }
    const group = b.slice(m[0].length, end < 0 ? b.length : end);
    if (!/^`[a-z]\w*`/.test(group) || / \/ /.test(group.replace(/\([^()]*\)/g, ""))) return [];
    return top(group).filter((n) => /^[a-z]\w*$/.test(n)).map((n) => `${m[1]}.${n}`);
  };
  for (let i = 0; i < lines.length; i++) {
    const h = /^#### `([\w-]+)` event/.exec(lines[i]!);
    if (!h) continue;
    const end = lines.findIndex((l, j) => j > i && /^#{2,4} /.test(l));
    for (let j = i + 1; j < (end < 0 ? lines.length : end); j++) {
      const label = lines[j]!.startsWith("**Fields:**") ? h[1]! : lines[j]!.startsWith("**Visits**") ? `${h[1]}, visits` : lines[j]!.startsWith("**Navigation paths**") ? `${h[1]}, navigation paths` : null;
      if (label) for (const b of bullets(j + 1)) add(label, [...top(b), ...nested(b)]);
    }
  }
  return out;
}

describe("genclass privacy: the field list is TELEMETRY.md's", () => {
  it("every field TELEMETRY.md lists is in the report's field list, and the report lists none it does not", () => {
    const md = readFileSync(new URL("../../runtime/TELEMETRY.md", import.meta.url), "utf8");
    const doc = telemetryFields(md);
    // the parse found the parts the review named: the analytics' navigation paths and visits
    expect(doc.get("interactions, navigation paths")).toEqual(new Set(["nav", "from", "fromMs", "first", "firstMs", "exit", "path"]));
    expect([...(doc.get("interactions, visits") ?? [])]).toContain("returning");
    // and a field's own fields (the user stories, N1: the browser sent session.device's, the report named none)
    expect([...(doc.get("session") ?? [])].filter((f) => f.startsWith("device."))).toEqual(["device.webgpu", "device.cores", "device.memoryGB", "device.crossOriginIsolated", "device.effectiveType", "device.saveData"]);
    expect([...(doc.get("session") ?? [])].filter((f) => f.startsWith("model."))).toEqual([]);
    const ours = new Map(TELEMETRY_FIELDS.map((e) => [e.event, new Set(e.fields)]));
    for (const [event, fields] of doc) {
      expect([event, ours.has(event)]).toEqual([event, true]);
      for (const f of fields) expect([event, f, ours.get(event)!.has(f)]).toEqual([event, f, true]);
    }
    for (const [event, fields] of ours) for (const f of fields) expect([event, f, doc.get(event)?.has(f)]).toEqual([event, f, true]);
    // and what situation text can hold: every item of TELEMETRY.md's list is one of ours
    const para = md.slice(md.indexOf("know what it can contain:**"), md.indexOf("Add a `redact` function"));
    let rest = para.replace(/^know what it can contain:\*\*/, "").replace(/\s+/g, " ");
    for (let d = 0; /\([^()]*\)/.test(rest) && d < 5; d++) rest = rest.replace(/\s*\([^()]*\)/g, "");
    for (const [phrase] of SITUATION_CONTENTS) {
      expect([phrase, rest.includes(phrase)]).toEqual([phrase, true]);
      rest = rest.replace(phrase, "");
    }
    expect(rest.replace(/\band\b|[,.;\s]/g, "")).toBe("");
  });
});

describe("genclass privacy: what is on, and where it goes", () => {
  it("the standard setup: diagnostics, analytics and Live Watch to genclass.dev, how long, and how to turn each off", async () => {
    const dir = app();
    expect(states(dir)).toEqual({ diagnostics: "on", analytics: "on", watch: "on" });
    const text = flat(await printed(async () => expect(await privacy({ cwd: dir })).toBe(0)));
    for (const s of ["No page text.", "page and image addresses", "Kept: 30 days", "Kept: 90 days", "npx genclass analytics off", "npx genclass live off", "npx genclass init --no-telemetry", "OpenAI's API", "Global Privacy Control", "Say that visits are recorded", "No cookies.", "not legal advice"]) expect(text).toContain(s);
    expect(text).not.toContain("Not read");
  });

  it("only what is on is said to be on: no options, telemetry off, a key missing, GenClass switched off", () => {
    expect(states(app(`globalThis.GENCLASS_CONFIG = { token: "${TOKEN}" };`))).toEqual({ diagnostics: "on", analytics: "off", watch: "off" });
    expect(states(app(`globalThis.GENCLASS_CONFIG = { token: "${TOKEN}", telemetry: false, analytics: true, watch: true };`))).toEqual({ diagnostics: "off", analytics: "off", watch: "off" });
    expect(states(app("globalThis.GENCLASS_CONFIG = { analytics: true };"))).toEqual({ diagnostics: "on", analytics: "off", watch: "off" });
    expect(states(app(`globalThis.GENCLASS_CONFIG = { token: "${TOKEN}", enabled: false, watch: true };`))).toEqual({ diagnostics: "off", analytics: "off", watch: "off" });
  });

  it("page text, a collector of the app's own, a webhook and the text model are named", () => {
    const r = report(app(`globalThis.GENCLASS_CONFIG = { analytics: true, telemetry: { endpoint: "https://logs.example.com/v1/events", include: { situation: true } }, sinks: ["console-json", "webhook:https://hooks.example.com/x"], model: { engine: "text" } };`));
    expect(r.sends.map((s: { id: string; state: string; to: string }) => [s.id, s.state, s.to])).toEqual([
      ["diagnostics", "on", "logs.example.com"],
      ["page-text", "on", "logs.example.com"],
      ["analytics", "on", "logs.example.com"],
      ["watch", "off", "logs.example.com"],
      ["webhook", "on", "hooks.example.com"],
    ]);
    expect(r.sends[0].what).not.toContain("No page text");
    expect(r.sends[0].kept).toBe("as long as that server keeps it.");
    expect(r.loads).toEqual([expect.objectContaining({ from: "cdn.jsdelivr.net", what: expect.stringContaining("Your setup uses it.") })]);
    expect(report(app(`globalThis.GENCLASS_CONFIG = { model: false };`)).loads).toEqual([]);
  });

  it("a script tag, a meta tag and the consent switches in the app's code", () => {
    const dir = tempDir();
    write(dir, {
      "index.html": `<!doctype html><html><head>\n<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0/dist/genclass.global.min.js" defer data-token="${TOKEN}" data-watch="on"></script> <!-- genclass:init -->\n</head><body></body></html>`,
      "app.js": "agreed.onclick = () => GenClass.runtime.analytics.start();\n",
    });
    const r = report(dir);
    expect(states(dir)).toEqual({ diagnostics: "on", analytics: "when called", watch: "on" });
    expect(r.sends[1].called).toBe("app.js:1");
    expect(r.runtime).toBe("1.0.0");
    expect(r.loads[0]).toMatchObject({ from: "cdn.jsdelivr.net", what: expect.stringContaining("IP address") });
    expect(readFileText('<meta name="genclass" content="telemetry=off, sink=webhook:https://x.example.com/y">', "index.html").sets[0].opts).toEqual({ telemetry: false, sinks: [] });
  });

  it("says the country is added, and nothing untrue of a transport, an address in capitals, telemetry not read, or words of the app's own", () => {
    const cfg = (more: string) => report(app(`globalThis.GENCLASS_CONFIG = { token: "${TOKEN}", ${more} };`));
    expect(cfg("").sends[0].what).toContain("genclass.dev adds the visitor's country");
    expect(cfg("telemetry: { transport: mine }").sends[0].where).toContain("another address: that is not read");
    expect(cfg('telemetry: { endpoint: "HTTPS://logs.example.com/x" }').sends[0]).toMatchObject({ to: "logs.example.com", what: expect.not.stringContaining("country") });
    expect(cfg("telemetry: tel").sends[0].where).not.toContain("localhost");
    expect(cfg("vocabulary: words").loads[0].what).toContain("is not read");
    expect(cfg('vocabulary: { diagnoses: { slow: "slow" } }').loads[0].what).toContain("Your setup uses it.");
    expect(cfg("").loads[0].what).toContain("questions, actions or diagnoses of its own");
    expect(cfg('learn: { persist: true, key: "k" }').stores).toEqual(expect.arrayContaining([expect.objectContaining({ where: "localStorage", name: "k:late" }), expect.objectContaining({ where: "localStorage", name: "k", what: expect.stringContaining("page paths") })]));
  });

  it("an older runtime is said to be older, and its text model is", () => {
    const r = report(app(undefined, {}, "0.3.2"));
    expect(r.notes.join(" ")).toContain("Yours is 0.3.2, and older versions can send more");
    expect(r.loads[0].what).toContain("Your setup uses it.");
  });

  it("an app without GenClass gets the standard setup's report; a folder without an app exits 1; a wrong option 2", async () => {
    const dir = tempDir();
    viteApp(dir);
    const text = flat(await printed(async () => expect(await privacy({ cwd: dir })).toBe(0)));
    expect(text).toContain("No file here starts GenClass yet");
    const root = tempDir();
    write(root, { "package.json": "{}" });
    viteApp(join(root, "apps", "shop"));
    expect(flat(await printed(async () => expect(await privacy({ cwd: root })).toBe(1)))).toContain("npx genclass privacy --cwd apps/shop");
    vi.spyOn(process.stderr, "write").mockImplementation((() => true) as never);
    expect(await run(["privacy", "--frob"])).toBe(2);
    expect(await run(["privacy", "--fix"])).toBe(2);
  });
});

describe("genclass privacy: what is not read is said, never counted as off", () => {
  const T = `token: "${TOKEN}"`;
  it.each([
    ["a variable", `const on = flag();\nglobalThis.GENCLASS_CONFIG = { ${T}, watch: on };`],
    ["a spread", `globalThis.GENCLASS_CONFIG = { ${T}, watch: false, ...more };`],
    ["a computed key", `globalThis.GENCLASS_CONFIG = { ${T}, [k]: true };`],
    ["an expression that starts as a literal", `globalThis.GENCLASS_CONFIG = { ${T}, watch: false || on };`],
    ["a condition", `if (prod) {\n  globalThis.GENCLASS_CONFIG = { ${T}, watch: false };\n}`],
    ["a condition without braces", `prod && (globalThis.GENCLASS_CONFIG = { ${T}, watch: false });`],
    ["a later write", `globalThis.GENCLASS_CONFIG = { ${T}, watch: false };\nglobalThis.GENCLASS_CONFIG.watch = on;`],
    ["Object.assign", `globalThis.GENCLASS_CONFIG = { ${T}, watch: false };\nObject.assign(globalThis.GENCLASS_CONFIG, more);`],
    ["two files that disagree", `globalThis.GENCLASS_CONFIG = { ${T}, watch: false };\nglobalThis.GENCLASS_CONFIG = { ${T}, watch: true };`],
  ])("%s", (_name, config) => {
    const r = report(app(config));
    expect(r.sends.find((s: { id: string }) => s.id === "watch").state).toBe("not read");
    expect(r.notRead.some((n: { option: string; at: string }) => n.option === "watch" && /^genclass\.config\.js:\d+$/.test(n.at))).toBe(true);
    expect(r.stores.some((s: { name: string }) => s.name.startsWith("genclass.watch"))).toBe(true);
  });

  it("options GenClass starts without (imported after it, or by no file) turn nothing off", () => {
    const off = `globalThis.GENCLASS_CONFIG = { ${T}, telemetry: false };\n`;
    const [config, auto] = AUTO.split(/(?<=\n)/);
    expect(states(app(off)).diagnostics).toBe("off");
    expect(states(app(off, { "src/main.jsx": auto! + config! })).diagnostics).toBe("not read");
    expect(states(app(off, { "src/main.jsx": auto! })).diagnostics).toBe("not read");
  });

  it("createRuntime, and options in GenClass.init() that come after GenClass started, are not read", async () => {
    const own = app(null, { "src/main.jsx": 'import { createRuntime } from "@genclass/runtime";\ncreateRuntime(options);\n' });
    expect(new Set(Object.values(states(own)))).toEqual(new Set(["not read"]));
    expect(flat(await printed(() => privacy({ cwd: own })))).toContain("src/main.jsx:1: any option");
    expect(opts("", `${AUTO}import { GenClass } from "@genclass/runtime";\nGenClass.init({ telemetry: false });\n`).telemetry).toBe(UNREAD);
    expect(opts("", 'import { GenClass } from "@genclass/runtime";\nGenClass.init({ telemetry: false });\n').telemetry).toBe(false);
  });

  it.each([
    ["an import() of /auto", 'if (prod) import("@genclass/runtime/auto");\n'],
    ["a script made in code", 's.src = "https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0/dist/genclass.global.min.js";\n'],
    ["a meta tag filled in by code", 'import "@genclass/runtime/auto";\nexport const head = <meta name="genclass" content={options} />;\n'],
    ["a script tag with spread attributes", 'export const T = () => <Script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0/dist/genclass.global.min.js" {...more} />;\n'],
  ])("%s", (_name, main) => {
    expect(states(app(null, { "src/main.jsx": main }))).toMatchObject({ diagnostics: "not read", watch: "not read" });
  });

  it("a key written where the options are not read counts as a key, so analytics are never said to be off for want of it", () => {
    const dir = app("globalThis.GENCLASS_CONFIG = { analytics: true };\n", { "src/keys.js": `// GenClass\nexport const KEY = "${TOKEN}";\n` });
    expect(states(dir).analytics).toBe("not read");
    expect(states(app('globalThis.GENCLASS_CONFIG = { analytics: true };\n// for GenClass: gc_AbCdEfGhIjKlMnOpQrStUv\n')).analytics).toBe("off");
  });

  it("comments, tests and types set nothing; a // or a quote inside a string ends nothing", () => {
    const o = opts(`// globalThis.GENCLASS_CONFIG = { watch: true };\n/* GENCLASS_CONFIG.telemetry = false */\nglobalThis.GENCLASS_CONFIG = {\n  token: "${TOKEN}", // the key\n  sinks: ["webhook:https://a.example.com/it's"],\n  analytics: !0,\n} as const;\n`);
    expect(o).toEqual({ token: TOKEN, sinks: ["webhook:https://a.example.com/it's"], analytics: true });
    const dir = app(undefined, { "src/x.test.js": "globalThis.GENCLASS_CONFIG = { telemetry: false };", "src/env.d.ts": "declare var GENCLASS_CONFIG: object;" });
    expect(states(dir).diagnostics).toBe("on");
  });
});

describe("genclass privacy: how it prints", () => {
  it("--json is the report as data, with every field; --all prints every field", async () => {
    const dir = app();
    const j = JSON.parse(await printed(async () => expect(await run(["privacy", "--json", "--cwd", dir])).toBe(0)));
    expect(j).toMatchObject({ ok: true, setUp: true, app: "shop", runtime: "1.0.0", describes: BUILD.runtimeVersion, notRead: [] });
    expect(j.fields).toHaveLength(TELEMETRY_FIELDS.length);
    const all = flat(await printed(() => privacy({ cwd: dir, all: true })));
    for (const e of TELEMETRY_FIELDS) for (const f of e.fields) expect(all).toContain(f);
  });

  it("needs no account, writes nothing, asks nothing of the network, and fits 58 columns with no dash or price", async () => {
    const dir = app(`globalThis.GENCLASS_CONFIG = { token: "${TOKEN}", analytics: true, watch: on, telemetry: { include: { situation: true } }, sinks: ["webhook:https://hooks.example.com/x"] };`);
    const net = vi.spyOn(globalThis, "fetch");
    const tree = () => (readdirSync(dir, { recursive: true }) as string[]).sort().map((f) => [f, statSync(join(dir, f)).mtimeMs]);
    const before = tree();
    vi.stubEnv("COLUMNS", "58");
    const text = await printed(async () => expect(await run(["privacy", "--all", "--cwd", dir])).toBe(0));
    vi.unstubAllEnvs();
    expect(net).not.toHaveBeenCalled();
    expect(tree()).toEqual(before);
    expect(text).not.toMatch(/[\u2013\u2014]|US\$/);
    for (const l of text.split("\n")) if (!/https:\/\//.test(l)) expect([l, l.length <= 58]).toEqual([l, true]);
    expect(readFileSync(join(dir, "genclass.config.js"), "utf8")).toContain("watch: on");
  });
});
