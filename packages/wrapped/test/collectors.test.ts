// Every collector against fixtures written in its tool's real on-disk format, in a temporary HOME. Each test reads
// every source twice (so a record seen twice must count once), includes a 2025 record (ignored) and a corrupted
// line or file (skipped without throwing), and checks that no assistant text ("zzassistant") or agent context
// ("zzsystem") is ever counted as something the person typed.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as zlib from "node:zlib";
import { createAccumulator } from "../src/core/model.mjs";
import { appDataDirs, dataDirs } from "../src/collect/fsutil.mjs";
import { COLLECTORS } from "../src/collect/providers/index.mjs";
import * as claudeCode from "../src/collect/providers/claude-code.mjs";
import * as geminiCli from "../src/collect/providers/gemini-cli.mjs";
import * as qwenCode from "../src/collect/providers/qwen-code.mjs";
import * as cursor from "../src/collect/providers/cursor.mjs";
import * as copilot from "../src/collect/providers/copilot.mjs";
import * as copilotCli from "../src/collect/providers/copilot-cli.mjs";
import { cline, kiloCode, rooCode } from "../src/collect/providers/cline.mjs";
import * as windsurf from "../src/collect/providers/windsurf.mjs";
import * as antigravity from "../src/collect/providers/antigravity.mjs";
import * as aider from "../src/collect/providers/aider.mjs";
import * as continueDev from "../src/collect/providers/continue.mjs";
import * as zed from "../src/collect/providers/zed.mjs";
import * as goose from "../src/collect/providers/goose.mjs";
import * as amp from "../src/collect/providers/amp.mjs";
import * as kiro from "../src/collect/providers/kiro.mjs";
import * as droid from "../src/collect/providers/factory-droid.mjs";
import * as lmStudio from "../src/collect/providers/lm-studio.mjs";
import * as jan from "../src/collect/providers/jan.mjs";
import { chatgptExports, claudeExports, importPath } from "../src/collect/providers/exports.mjs";
import { listZip, readZipEntry } from "../src/core/zip.mjs";
import { detectExport, readChatGPT, readClaude, readExportZip } from "../src/core/exports.mjs";

let DatabaseSync: any = null;
try {
  const warn = process.emitWarning;
  process.emitWarning = () => {};
  DatabaseSync = (await import("node:sqlite")).DatabaseSync;
  process.emitWarning = warn;
} catch {
  DatabaseSync = null;
}
const sqliteIt = DatabaseSync ? it : it.skip;

const NOW = Date.parse("2026-12-31T00:00:00Z");
const T = (s: string) => Date.parse(s);
const S = (s: string) => Math.floor(Date.parse(s) / 1000);
const est = (s: string) => Math.ceil(s.length / 4);
const ENV = ["HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "APPDATA", "LOCALAPPDATA", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "GEMINI_CLI_HOME", "COPILOT_HOME", "CONTINUE_GLOBAL_DIR", "GOOSE_PATH_ROOT", "CLINE_DIR", "CLINE_DATA_DIR", "LMSTUDIO_HOME"];

let H = "";
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  H = mkdtempSync(join(tmpdir(), "gc-wrapped-test-"));
  for (const k of ENV) delete process.env[k];
  process.env.HOME = H;
  process.env.USERPROFILE = H;
  if (process.platform === "win32") {
    process.env.APPDATA = join(H, "AppData", "Roaming");
    process.env.LOCALAPPDATA = join(H, "AppData", "Local");
  }
});

afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  rmSync(H, { recursive: true, force: true });
});

function put(path: string, content: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === "string" || Buffer.isBuffer(content) ? (content as any) : JSON.stringify(content));
  return path;
}

const jsonl = (lines: unknown[]) => lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n";

function sqlite(path: string, schema: string, rows: [string, unknown[]][]) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(schema);
  for (const [sql, params] of rows) db.prepare(sql).run(...(params as any[]));
  db.close();
}

const old = (path: string) => utimesSync(path, new Date("2025-06-01"), new Date("2025-06-01"));
/** For a session with no date in it, which is dated by its file: these tests read 2026, whatever the year is now. */
const in2026 = (path: string) => utimesSync(path, new Date("2026-06-01"), new Date("2026-06-01"));

/** discover() + read() (every source twice) into a 2026 accumulator, with every call recorded. */
async function run(c: any, { twice = true } = {}) {
  const acc: any = createAccumulator({ year: 2026, now: NOW });
  const calls: any = { prompts: [], replies: [], tools: [], activity: [], errors: [], notes: [] };
  const spy = Object.create(acc);
  spy.prompt = (p: any) => (calls.prompts.push(p), acc.prompt(p));
  spy.reply = (r: any) => (calls.replies.push(r), acc.reply(r));
  spy.tool = (t: any) => (calls.tools.push(t), acc.tool(t));
  spy.activity = (a: any) => (calls.activity.push(a), acc.activity(a));
  spy.error = (e: any) => (calls.errors.push(e), acc.error(e));
  spy.note = (p: string, m: string, r: string) => (calls.notes.push({ provider: p, metric: m, reason: r }), acc.note(p, m, r));
  const sources = await c.discover();
  for (const s of sources) {
    await c.read(s, spy, { since: acc.yearStart });
    if (twice) await c.read(s, spy, { since: acc.yearStart });
  }
  const data = acc.finish();
  for (const p of calls.prompts) expect(String(p.text)).not.toMatch(/zzassistant|zzsystem/);
  const p = data.providers.find((x: any) => x.id === c.provider) ?? null;
  return { sources, data, p, calls };
}

describe("Gemini CLI and Qwen Code", () => {
  it("reads chat recordings, logs.json and the JSONL session format", async () => {
    const proj = join(H, ".gemini", "tmp", "a".repeat(64));
    const session = {
      sessionId: "s1",
      projectHash: "a".repeat(64),
      startTime: "2026-03-10T10:00:00Z",
      lastUpdated: "2026-03-10T10:01:00Z",
      messages: [
        { id: "m1", timestamp: "2026-03-10T10:00:00Z", type: "user", content: "please fix the login bug" },
        { id: "m2", timestamp: "2026-03-10T10:00:05Z", type: "gemini", content: "zzassistant here is a fix", model: "gemini-2.5-pro", tokens: { input: 1000, output: 200, cached: 400, thoughts: 50, tool: 10, total: 1260 }, toolCalls: [{ id: "t1", name: "read_file", status: "success" }, { id: "t2", name: "run_shell_command", status: "cancelled" }] },
        { id: "m3", timestamp: "2025-06-01T10:00:00Z", type: "user", content: "a prompt from last year" },
        { id: "m4", timestamp: "2026-03-10T10:01:00Z", type: "error", content: "429 quota exceeded" },
      ],
    };
    put(join(proj, "chats", "session-2026-03-10T10-00-s1.json"), session);
    put(join(proj, "chats", "session-copy.json"), session);
    put(join(proj, "chats", "session-bad.json"), "{not json");
    old(put(join(proj, "chats", "session-old.json"), { ...session, sessionId: "s-old", messages: [{ id: "x", timestamp: "2026-01-02T10:00:00Z", type: "user", content: "file untouched this year" }] }));
    put(join(proj, "logs.json"), [
      { sessionId: "s1", messageId: 0, type: "user", message: "please fix the login bug", timestamp: "2026-03-10T10:00:00Z" },
      { sessionId: "s2", messageId: 0, type: "user", message: "write a test for the parser", timestamp: "2026-04-01T09:00:00Z" },
      { sessionId: "s2", messageId: 1, type: "user", message: "/stats", timestamp: "2026-04-01T09:01:00Z" },
    ]);
    const { p, data, sources } = await run(geminiCli);
    expect(sources).toHaveLength(1);
    expect(p.prompts).toBe(2);
    expect(p.replies).toBe(1);
    expect(p.tokens).toMatchObject({ input: 610, output: 200, reasoning: 50, cacheRead: 400 });
    expect(p.models).toEqual(["gemini-2.5-pro"]);
    expect(p.tools).toBe(2);
    expect(data.errors.rejected).toBeGreaterThanOrEqual(1);
    expect(data.errors.rateLimit).toBeGreaterThanOrEqual(1);
    expect(data.ignored.outside).toBeGreaterThan(0);
  });

  it("reads Qwen Code's JSONL ChatRecords and its Gemini-format tmp folder", async () => {
    put(join(H, ".qwen", "projects", "-Users-me-app", "chats", "q1.jsonl"), jsonl([
      { uuid: "u1", sessionId: "q1", timestamp: "2026-05-01T09:00:00Z", type: "user", cwd: "/Users/me/app", message: { role: "user", parts: [{ text: "add dark mode to settings" }] } },
      { uuid: "a1", sessionId: "q1", timestamp: "2026-05-01T09:00:09Z", type: "assistant", cwd: "/Users/me/app", model: "qwen3-coder-plus", message: { role: "model", parts: [{ text: "zzassistant ok" }, { functionCall: { name: "edit", args: {} } }] }, usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 100, cachedContentTokenCount: 200, totalTokenCount: 600 } },
      { uuid: "t1", sessionId: "q1", timestamp: "2026-05-01T09:00:10Z", type: "tool_result", message: { role: "user", parts: [{ functionResponse: { name: "edit", response: { output: "zzassistant done" } } }] } },
      { uuid: "u0", sessionId: "q1", timestamp: "2025-05-01T09:00:00Z", type: "user", message: { role: "user", parts: [{ text: "old" }] } },
      "garbage {",
    ]));
    put(join(H, ".qwen", "tmp", "b".repeat(64), "logs.json"), [{ sessionId: "q9", messageId: 0, type: "user", message: "explain the build script", timestamp: "2026-05-02T09:00:00Z" }]);
    const { p, data } = await run(qwenCode);
    expect(p.prompts).toBe(2);
    expect(p.replies).toBe(1);
    expect(p.tokens).toMatchObject({ input: 300, cacheRead: 200, output: 100 });
    expect(p.models).toEqual(["qwen3-coder-plus"]);
    expect(p.tools).toBe(1);
    expect(data.projects.map((x: any) => x.name)).toContain("app");
  });
});

describe("Cursor", () => {
  sqliteIt("reads composers and bubbles, the old chat panel, workspace projects and cursor-agent chats", async () => {
    const user = join(appDataDirs()[0], "Cursor", "User");
    const kv = "create table cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB); create table ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);";
    const row = (k: string, v: unknown) => ["insert into cursorDiskKV (key, value) values (?, ?)", [k, typeof v === "string" ? v : JSON.stringify(v)]] as [string, unknown[]];
    sqlite(join(user, "globalStorage", "state.vscdb"), kv, [
      row("composerData:c1", { _v: 3, composerId: "c1", createdAt: T("2026-02-01T10:00:00Z"), lastUpdatedAt: T("2026-02-01T10:05:00Z"), modelConfig: { modelName: "claude-4-sonnet" }, fullConversationHeadersOnly: [{ bubbleId: "b1", type: 1 }] }),
      row("bubbleId:c1:b1", { bubbleId: "b1", type: 1, text: "refactor the payment module", createdAt: "2026-02-01T10:00:00Z" }),
      row("bubbleId:c1:b2", { bubbleId: "b2", type: 2, text: "zzassistant done", tokenCount: { inputTokens: 0, outputTokens: 0 }, createdAt: "2026-02-01T10:00:10Z" }),
      row("bubbleId:c1:b3", { bubbleId: "b3", type: 2, text: "", toolFormerData: { name: "edit_file" }, createdAt: "2026-02-01T10:00:11Z" }),
      row("bubbleId:c1:b4", { bubbleId: "b4", type: 2, text: "zzassistant recorded", tokenCount: { inputTokens: 1200, outputTokens: 300 }, modelInfo: { modelName: "gpt-5" }, createdAt: "2026-02-01T10:00:20Z" }),
      row("bubbleId:c1:bad", "not json"),
      row("composerData:old", { composerId: "old", createdAt: T("2025-03-01T10:00:00Z"), lastUpdatedAt: T("2025-03-01T10:00:00Z") }),
      row("bubbleId:old:x", { bubbleId: "x", type: 1, text: "from a 2025 composer", createdAt: "2026-03-01T10:00:00Z" }),
      row("composerData:c2", { _v: 1, composerId: "c2", createdAt: T("2026-03-01T10:00:00Z"), lastUpdatedAt: T("2026-03-01T10:01:00Z"), conversation: [{ bubbleId: "x1", type: 1, text: "explain this regex" }, { bubbleId: "x2", type: 2, text: "zzassistant it matches digits" }] }),
    ]);
    const ws = join(user, "workspaceStorage", "h1");
    put(join(ws, "workspace.json"), { folder: "file:///Users/me/payments" });
    sqlite(join(ws, "state.vscdb"), "create table ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB);", [
      ["insert into ItemTable values (?, ?)", ["composer.composerData", JSON.stringify({ allComposers: [{ composerId: "c1" }] })]],
      ["insert into ItemTable values (?, ?)", ["workbench.panel.aichat.view.aichat.chatdata", JSON.stringify({ tabs: [{ tabId: "t1", lastSendTime: T("2026-01-15T12:00:00Z"), bubbles: [{ type: "user", id: "u", text: "what does this function do" }, { type: "ai", id: "a", text: "zzassistant it sorts" }] }] })]],
    ]);
    const meta = Buffer.from(JSON.stringify({ agentId: "ag1", createdAt: T("2026-06-01T08:00:00Z"), lastUsedModel: "gpt-5" })).toString("hex");
    sqlite(join(H, ".cursor", "chats", "wshash", "chat1", "store.db"), "create table meta (key TEXT PRIMARY KEY, value TEXT); create table blobs (id TEXT PRIMARY KEY, data BLOB);", [
      ["insert into meta values (?, ?)", ["0", meta]],
      ["insert into blobs values (?, ?)", ["b1", Buffer.from(JSON.stringify({ role: "user", content: [{ type: "text", text: "<user_info>zzsystem os</user_info>\n<user_query>add retries to fetch</user_query>" }] }))]],
      ["insert into blobs values (?, ?)", ["b2", Buffer.from(JSON.stringify({ role: "assistant", content: [{ type: "text", text: "zzassistant added" }, { type: "tool-call", toolName: "edit" }] }))]],
      ["insert into blobs values (?, ?)", ["b3", Buffer.from([0x0a, 0x01, 0xff])]],
    ]);
    const { p, data, calls, sources } = await run(cursor);
    expect(sources).toHaveLength(2);
    expect(p.prompts).toBe(4);
    expect(p.replies).toBe(5);
    expect(p.tokens.input).toBe(1200);
    expect(p.tokens.output).toBe(300 + est("zzassistant done") + est("zzassistant it matches digits") + est("zzassistant it sorts") + est("zzassistant added"));
    expect(p.tools).toBe(2);
    expect(p.models).toEqual(expect.arrayContaining(["claude-4-sonnet", "gpt-5"]));
    expect(data.projects.map((x: any) => x.name)).toContain("payments");
    expect(calls.notes.some((n: any) => n.metric === "tokens")).toBe(true);
    expect(calls.prompts.some((x: any) => x.text === "from a 2025 composer")).toBe(false);
  });
});

describe("GitHub Copilot", () => {
  it("reads VS Code chat sessions (.json and the .jsonl change log), deduping a copied session", async () => {
    const user = join(appDataDirs()[0], "Code", "User");
    const s1 = {
      version: 3,
      sessionId: "cs1",
      creationDate: T("2026-04-02T08:00:00Z"),
      requests: [
        { requestId: "r1", timestamp: T("2026-04-02T08:00:10Z"), message: { text: "why is this test flaky" }, response: [{ value: "zzassistant because of timing" }], modelId: "copilot/gpt-4.1", result: { metadata: { toolCallRounds: [{ toolCalls: [{ name: "read_file" }] }] } } },
        { requestId: "r2", timestamp: T("2026-04-02T08:02:00Z"), message: { text: "make it deterministic please" }, response: [{ kind: "markdownContent", content: { value: "zzassistant done" } }], modelId: "copilot/claude-sonnet-4", promptTokens: 900, completionTokens: 120, isCanceled: true },
        { requestId: "r3", timestamp: T("2025-04-02T08:00:00Z"), message: { text: "old question" }, response: [{ value: "zzassistant old" }] },
      ],
    };
    put(join(user, "workspaceStorage", "h1", "workspace.json"), { folder: "file:///Users/me/webapp" });
    put(join(user, "workspaceStorage", "h1", "chatSessions", "cs1.json"), s1);
    put(join(user, "workspaceStorage", "h2", "workspace.json"), { folder: "file:///Users/me/webapp" });
    put(join(user, "workspaceStorage", "h2", "chatSessions", "cs1.json"), s1);
    put(join(user, "workspaceStorage", "h2", "chatSessions", "broken.json"), "{");
    put(join(user, "globalStorage", "emptyWindowChatSessions", "cs2.jsonl"), jsonl([
      { kind: 0, v: { version: 3, sessionId: "cs2", creationDate: T("2026-05-01T08:00:00Z"), requests: [] } },
      { kind: 2, k: ["requests"], v: [{ requestId: "q1", timestamp: T("2026-05-01T08:00:05Z"), message: { text: "summarize this file" }, response: [] }] },
      { kind: 1, k: ["requests", 0, "response"], v: [{ value: "zzassistant summary" }] },
      { kind: 1, k: ["requests", 0, "modelId"], v: "copilot/gpt-5" },
      "garbage",
    ]));
    const { p, data } = await run(copilot);
    expect(p.prompts).toBe(3);
    expect(p.replies).toBe(3);
    expect(p.tokens.input).toBe(900);
    expect(p.tokens.output).toBe(120 + est("zzassistant because of timing") + est("zzassistant summary"));
    expect(p.tools).toBe(1);
    expect(p.models).toEqual(expect.arrayContaining(["gpt-4.1", "claude-sonnet-4", "gpt-5"]));
    expect(p.tokenSource).toBe("estimated");
    expect(data.errors.interrupt).toBeGreaterThanOrEqual(1);
    expect(data.projects.map((x: any) => x.name)).toContain("webapp");
  });

  it("reads Copilot CLI event logs, shutdown totals and early timeline files", async () => {
    const root = join(H, ".copilot");
    put(join(root, "session-state", "sid1", "events.jsonl"), jsonl([
      { id: "e1", type: "session.start", timestamp: "2026-06-01T10:00:00Z", data: { sessionId: "sid1", context: { cwd: "/Users/me/cli-proj" }, selectedModel: "claude-sonnet-4.5" } },
      { id: "e2", type: "user.message", timestamp: "2026-06-01T10:00:01Z", data: { content: "list the failing tests" } },
      { id: "e3", type: "assistant.message", timestamp: "2026-06-01T10:00:05Z", data: { messageId: "m1", content: "zzassistant running", toolRequests: [{ toolCallId: "tc1", name: "bash" }] } },
      { id: "e4", type: "tool.execution_start", timestamp: "2026-06-01T10:00:06Z", data: { toolCallId: "tc1", toolName: "bash" } },
      { id: "e5", type: "session.usage_record", timestamp: "2026-06-01T10:00:07Z", data: { usage: { model: "claude-sonnet-4.5", inputTokens: 5000, outputTokens: 300, cacheReadTokens: 4000, cacheWriteTokens: 500, reasoningTokens: 0 } } },
      { id: "e6", type: "abort", timestamp: "2026-06-01T10:00:08Z", data: {} },
      { id: "e7", type: "user.message", timestamp: "2025-06-01T10:00:00Z", data: { content: "last year" } },
      "{broken",
    ]));
    put(join(root, "session-state", "sid3", "events.jsonl"), jsonl([
      { id: "f1", type: "session.start", timestamp: "2026-06-02T10:00:00Z", data: { sessionId: "sid3", selectedModel: "gpt-5" } },
      { id: "f2", type: "user.message", timestamp: "2026-06-02T10:00:01Z", data: { content: "write the changelog" } },
      { id: "f3", type: "assistant.message", timestamp: "2026-06-02T10:00:03Z", data: { messageId: "n1", content: "zzassistant one" } },
      { id: "f4", type: "assistant.message", timestamp: "2026-06-02T10:00:04Z", data: { messageId: "n2", content: "zzassistant two" } },
      { id: "f5", type: "session.shutdown", timestamp: "2026-06-02T10:05:00Z", data: { modelMetrics: { "gpt-5": { usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 } } } } },
    ]));
    put(join(root, "history-session-state", "session_h1.json"), {
      sessionId: "h1",
      startTime: "2026-02-02T10:00:00Z",
      timeline: [
        { id: "1", type: "user", text: "hello there friend", timestamp: "2026-02-02T10:00:01Z" },
        { id: "2", type: "copilot", text: "zzassistant hi", timestamp: "2026-02-02T10:00:02Z" },
        { id: "3", type: "tool_call_requested", name: "view", timestamp: "2026-02-02T10:00:03Z" },
      ],
    });
    const { p, data } = await run(copilotCli);
    expect(p.prompts).toBe(3);
    expect(p.replies).toBe(4);
    expect(p.tokens).toMatchObject({ input: 500 + 100, output: 300 + 50 + est("zzassistant hi"), cacheRead: 4000, cacheWrite: 500 });
    expect(p.tools).toBe(2);
    expect(p.models).toEqual(expect.arrayContaining(["claude-sonnet-4.5", "gpt-5"]));
    expect(data.errors.interrupt).toBeGreaterThanOrEqual(1);
  });
});

describe("Cline, Roo Code and Kilo Code", () => {
  const T1 = T("2026-07-01T10:00:00Z");
  const task = (first = "build a todo app with react") => [
    { ts: T1, type: "say", say: "task", text: first },
    { ts: T1 + 1000, type: "say", say: "api_req_started", text: JSON.stringify({ request: "zzsystem", tokensIn: 100, tokensOut: 50, cacheWrites: 1000, cacheReads: 2000, cost: 0.0123 }), modelInfo: { modelId: "claude-sonnet-4-5", providerId: "anthropic" } },
    { ts: T1 + 2000, type: "say", say: "text", text: "zzassistant sure" },
    { ts: T1 + 3000, type: "ask", ask: "tool", text: JSON.stringify({ tool: "readFile", path: "src/app.ts" }) },
    { ts: T1 + 4000, type: "ask", ask: "command", text: "npm test" },
    { ts: T1 + 5000, type: "say", say: "user_feedback", text: "use typescript instead" },
    { ts: T1 + 6000, type: "say", say: "api_req_started", text: JSON.stringify({ tokensIn: 10, tokensOut: 5, cost: 0.001 }) },
    { ts: T1 + 7000, type: "say", say: "api_req_started", text: JSON.stringify({ request: "still streaming" }) },
    { ts: T1 + 8000, type: "ask", ask: "tool", partial: true, text: "{" },
    { ts: T1 + 9000, type: "ask", ask: "api_req_failed", text: "429 Too Many Requests" },
    { ts: T("2025-07-01T10:00:00Z"), type: "say", say: "user_feedback", text: "from last year" },
  ];

  for (const [c, ext] of [[cline, "saoudrizwan.claude-dev"], [rooCode, "rooveterinaryinc.roo-cline"], [kiloCode, "kilocode.kilo-code"]] as const) {
    it(`reads ${c.provider} tasks`, async () => {
      const tasks = join(appDataDirs()[0], "Code", "User", "globalStorage", ext, "tasks");
      put(join(tasks, "1751364000000", "ui_messages.json"), task());
      put(join(tasks, "1751364000000", "task_metadata.json"), { model_usage: [{ ts: T1, model_id: "claude-sonnet-4-5", model_provider_id: "anthropic", mode: "act" }] });
      put(join(tasks, "broken", "ui_messages.json"), "[{");
      put(join(tasks, "sub", "ui_messages.json"), [
        { ts: T1 + 60_000, type: "say", say: "task", text: "zzsystem subtask written by the parent agent" },
        { ts: T1 + 61_000, type: "say", say: "api_req_started", text: JSON.stringify({ tokensIn: 1, tokensOut: 1 }) },
      ]);
      put(join(tasks, "sub", "history_item.json"), { id: "sub", parentTaskId: "1751364000000" });
      const { p, data } = await run(c);
      expect(p.prompts).toBe(2);
      expect(p.replies).toBe(3);
      expect(p.tokens).toMatchObject({ input: 111, output: 56, cacheRead: 2000, cacheWrite: 1000 });
      expect(p.cost).toBe(0.01);
      expect(p.tools).toBe(2);
      expect(p.models).toEqual(["claude-sonnet-4-5"]);
      expect(data.errors.rateLimit).toBeGreaterThanOrEqual(1);
    });
  }

  it("reads Cline CLI sessions (messages with metrics) beside the extension's tasks", async () => {
    const dir = join(H, ".cline", "data", "sessions", "s9");
    put(join(dir, "s9.json"), { session_id: "s9", provider: "anthropic", model: "claude-opus-4-5", cwd: "/Users/me/logger" });
    put(join(dir, "s9.messages.json"), {
      sessionId: "s9",
      messages: [
        { id: "1", role: "user", ts: T("2026-08-01T10:00:00Z"), content: [{ type: "text", text: "<task>\nadd logging\n</task>" }, { type: "text", text: "<environment_details>\nzzsystem cwd\n</environment_details>" }] },
        { id: "2", role: "assistant", ts: T("2026-08-01T10:00:05Z"), content: [{ type: "text", text: "zzassistant ok" }, { type: "tool_use", id: "t", name: "write_to_file", input: {} }], modelInfo: { id: "claude-opus-4-5", provider: "anthropic" }, metrics: { inputTokens: 3000, outputTokens: 200, cacheReadTokens: 2000, cacheWriteTokens: 500, cost: 0.05 } },
        { id: "3", role: "user", ts: T("2026-08-01T10:00:06Z"), content: [{ type: "tool_result", tool_use_id: "t", content: "zzassistant tool output" }] },
      ],
    });
    const { p, data } = await run(cline);
    expect(p.prompts).toBe(1);
    expect(p.replies).toBe(1);
    expect(p.tokens).toMatchObject({ input: 500, output: 200, cacheRead: 2000, cacheWrite: 500 });
    expect(p.cost).toBe(0.05);
    expect(p.tools).toBe(1);
    expect(data.projects.map((x: any) => x.name)).toContain("logger");
  });
});

describe("Windsurf and Antigravity (encrypted histories)", () => {
  it("counts Windsurf sessions and dates only, and says so", async () => {
    const dir = join(H, ".codeium", "windsurf", "cascade");
    put(join(dir, "11111111-aaaa.pb"), Buffer.from([1, 2, 3, 4]));
    put(join(dir, "22222222-bbbb.pb"), Buffer.from([5, 6]));
    old(put(join(dir, "33333333-cccc.pb"), Buffer.from([7])));
    const { calls, sources } = await run(windsurf);
    expect(sources[0].files).toHaveLength(3);
    expect(new Set(calls.activity.map((a: any) => a.session))).toEqual(new Set(["11111111-aaaa", "22222222-bbbb"]));
    expect(calls.prompts).toHaveLength(0);
    expect(calls.replies).toHaveLength(0);
    expect(calls.notes.some((n: any) => n.provider === "windsurf" && /encrypt/.test(n.reason))).toBe(true);
  });

  it("counts Antigravity conversations from .pb files, brain artifacts and annotations", async () => {
    const root = join(H, ".gemini", "antigravity");
    put(join(root, "conversations", "c1.pb"), Buffer.from([1, 2, 3]));
    put(join(root, "brain", "c1", "task.md"), "- [x] zzsystem plan");
    put(join(root, "brain", "c1", "task.md.metadata.json"), { artifactType: "ARTIFACT_TYPE_TASK", summary: "zzsystem", updatedAt: "2026-07-01T10:00:00Z" });
    put(join(root, "annotations", "c1.pbtxt"), `last_user_view_time:{seconds:${S("2026-07-01T11:00:00Z")}}`);
    const { calls } = await run(antigravity, { twice: false });
    expect(calls.activity.length).toBeGreaterThanOrEqual(4);
    expect(new Set(calls.activity.map((a: any) => a.session))).toEqual(new Set(["c1"]));
    expect(calls.activity.some((a: any) => a.ts === T("2026-07-01T10:00:00Z"))).toBe(true);
    expect(calls.activity.some((a: any) => a.ts === T("2026-07-01T11:00:00Z"))).toBe(true);
    expect(calls.notes.some((n: any) => n.provider === "antigravity")).toBe(true);
  });
});

describe("Aider", () => {
  it("finds chat histories in code folders and reads prompts, tokens, costs and models", async () => {
    const dir = join(H, "code", "proj");
    put(join(dir, ".aider.chat.history.md"), [
      "",
      "# aider chat started at 2026-03-05 14:00:00",
      "",
      "> Aider v0.86.1",
      "> Main model: anthropic/claude-sonnet-4-5 with diff edit format, infinite output",
      "> Weak model: anthropic/claude-haiku-4-5",
      "",
      "#### add a health check endpoint  ",
      "#### with a json body",
      "",
      "zzassistant Here is the change:",
      "",
      "#### Step 1",
      "",
      "zzassistant more text",
      "",
      "> Tokens: 12k sent, 1.5k cache write, 6.1k cache hit, 1.2k received. Cost: $0.02 message, $0.02 session.",
      "> Applied edit to app.py",
      "",
      "#### /add app.py",
      "",
      "> Added app.py to the chat",
      "",
      "#### /ask why does it use flask",
      "",
      "zzassistant Because it is small.",
      "",
      "> Tokens: 950 sent, 300 received. Cost: $0.0050 message, $0.03 session.",
      "",
      "# aider chat started at 2025-12-01 09:00:00",
      "",
      "#### a message from last year",
      "",
      "> Tokens: 1k sent, 100 received.",
      "",
    ].join("\n"));
    put(join(dir, ".aider.input.history"), [
      "",
      "# 2026-03-05 14:00:30.123456",
      "+add a health check endpoint",
      "+with a json body",
      "",
      "# 2026-03-05 14:05:00.000000",
      "+/add app.py",
      "",
      "# 2026-03-05 14:06:00.000000",
      "+/ask why does it use flask",
      "",
    ].join("\n"));
    const { p, data, calls, sources } = await run(aider);
    expect(sources[0].files.map((f: any) => f.path)).toEqual([join(dir, ".aider.chat.history.md")]);
    expect(p.prompts).toBe(2);
    expect(p.replies).toBe(2);
    expect(p.tokens).toMatchObject({ input: 4400 + 950, cacheRead: 6100, cacheWrite: 1500, output: 1500 });
    expect(p.cost).toBe(0.03);
    expect(p.models).toEqual(["anthropic/claude-sonnet-4-5"]);
    expect(calls.prompts.find((x: any) => x.text.startsWith("add a health")).ts).toBe(new Date(2026, 2, 5, 14, 0, 30, 123).getTime());
    expect(calls.prompts.map((x: any) => x.text)).toContain("why does it use flask");
    expect(data.ignored.outside).toBeGreaterThan(0);
    expect(data.projects.map((x: any) => x.name)).toContain("proj");
  });
});

describe("Continue", () => {
  it("takes replies from the usage log and prompts from sessions", async () => {
    const root = join(H, ".continue");
    put(join(root, "sessions", "sessions.json"), [{ sessionId: "cs1", title: "x", dateCreated: String(T("2026-05-05T10:00:00Z")), workspaceDirectory: "file:///Users/me/shop" }]);
    put(join(root, "sessions", "cs1.json"), {
      sessionId: "cs1",
      title: "x",
      workspaceDirectory: "/Users/me/shop",
      history: [
        { message: { role: "user", content: "add a cart badge" }, contextItems: [] },
        { message: { role: "assistant", content: "zzassistant done", toolCalls: [{ id: "t", type: "function", function: { name: "edit_existing_file", arguments: "{}" } }] }, promptLogs: [{ completionOptions: { model: "claude-sonnet-4" } }] },
        { message: { role: "user", content: [{ type: "text", text: "now make it red" }] } },
        { message: { role: "assistant", content: "zzassistant red" } },
      ],
    });
    put(join(root, "sessions", "broken.json"), "{");
    put(join(root, "dev_data", "0.2.0", "tokensGenerated.jsonl"), jsonl([
      { model: "claude-sonnet-4", provider: "anthropic", promptTokens: 1500, generatedTokens: 200, timestamp: "2026-05-05T10:00:05Z" },
      { model: "claude-sonnet-4", provider: "anthropic", promptTokens: 1500, generatedTokens: 200, timestamp: "2026-05-05T10:01:05Z" },
      { model: "gpt-4o", provider: "openai", promptTokens: 9, generatedTokens: 9, timestamp: "2025-05-05T10:00:05Z" },
      "not json",
    ]));
    const { p, data } = await run(continueDev);
    expect(p.prompts).toBe(2);
    expect(p.replies).toBe(2);
    expect(p.tokens).toMatchObject({ input: 3000, output: 400 });
    expect(p.tokenSource).toBe("recorded");
    expect(p.tools).toBe(1);
    expect(data.projects.map((x: any) => x.name)).toContain("shop");
  });

  it("estimates replies from sessions when there is no usage log", async () => {
    in2026(put(join(H, ".continue", "sessions", "cs2.json"), { sessionId: "cs2", history: [{ message: { role: "user", content: "hello there" } }, { message: { role: "assistant", content: "zzassistant hi" } }] }));
    const { p } = await run(continueDev);
    expect(p.prompts).toBe(1);
    expect(p.replies).toBe(1);
    expect(p.tokens.output).toBe(est("zzassistant hi"));
    expect(p.tokenSource).toBe("estimated");
  });
});

describe("Zed", () => {
  sqliteIt("reads agent threads (JSON and zstd, both message shapes) with the thread's token totals", async () => {
    const newer = {
      title: "x",
      version: "0.3.0",
      updated_at: "2026-08-01T12:00:00Z",
      model: { provider: "zed.dev", model: "claude-sonnet-4" },
      messages: [
        { User: { id: "u1", content: [{ Text: "rename the config loader" }, { Mention: { uri: "file:///x", content: "zzsystem file" } }] } },
        { Agent: { content: [{ Thinking: { text: "zzassistant thinking", signature: "s" } }, { Text: "zzassistant renamed" }, { ToolUse: { id: "t", name: "edit_file", raw_input: "{}", input: {}, is_input_complete: true } }], tool_results: {} } },
        "Resume",
        { User: { id: "u2", content: [{ Text: "also update the docs" }] } },
        { Agent: { content: [{ Text: "zzassistant docs" }], tool_results: {} } },
      ],
      request_token_usage: { u1: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 500 }, u2: { input_tokens: 200, output_tokens: 50 } },
      cumulative_token_usage: { input_tokens: 1200, output_tokens: 150, cache_read_input_tokens: 500, cache_creation_input_tokens: 0 },
    };
    const older = {
      version: "0.2.0",
      updated_at: "2026-08-02T12:00:00Z",
      model: { provider: "anthropic", model: "claude-3-7-sonnet" },
      messages: [
        { id: 0, role: "user", segments: [{ type: "text", text: "explain closures" }], tool_uses: [] },
        { id: 1, role: "assistant", segments: [{ type: "text", text: "zzassistant closures capture" }], tool_uses: [] },
      ],
      request_token_usage: [],
      cumulative_token_usage: {},
    };
    const zstd = typeof (zlib as any).zstdCompressSync === "function";
    const olderData = zstd ? (zlib as any).zstdCompressSync(Buffer.from(JSON.stringify(older))) : Buffer.from(JSON.stringify(older));
    sqlite(join(dataDirs()[0], "zed", "threads", "threads.db"), "create table threads (id TEXT PRIMARY KEY, summary TEXT NOT NULL, updated_at TEXT NOT NULL, data_type TEXT NOT NULL, data BLOB NOT NULL);", [
      ["insert into threads values (?, ?, ?, ?, ?)", ["th1", "x", "2026-08-01T12:00:00Z", "json", Buffer.from(JSON.stringify(newer))]],
      ["insert into threads values (?, ?, ?, ?, ?)", ["th2", "y", "2026-08-02T12:00:00Z", zstd ? "zstd" : "json", olderData]],
      ["insert into threads values (?, ?, ?, ?, ?)", ["th3", "z", "2025-08-02T12:00:00Z", "json", Buffer.from(JSON.stringify({ ...older, messages: [{ role: "user", segments: [{ type: "text", text: "last year" }] }] }))]],
      ["insert into threads values (?, ?, ?, ?, ?)", ["th4", "w", "2026-08-03T12:00:00Z", "json", Buffer.from("not json")]],
    ]);
    const { p, calls } = await run(zed);
    expect(p.prompts).toBe(3);
    expect(p.replies).toBe(3);
    expect(p.tokens).toMatchObject({ input: 1200, output: 150 + est("zzassistant closures capture"), cacheRead: 500 });
    expect(p.tools).toBe(1);
    expect(p.models).toEqual(expect.arrayContaining(["claude-sonnet-4", "claude-3-7-sonnet"]));
    expect(calls.notes.some((n: any) => n.metric === "times")).toBe(true);
  });
});

describe("Goose", () => {
  it("reads JSONL sessions with session token totals", async () => {
    put(join(dataDirs()[0], "goose", "sessions", "20260601_1.jsonl"), jsonl([
      { working_dir: "/Users/me/api", description: "x", message_count: 4, total_tokens: 500, input_tokens: 400, output_tokens: 100, accumulated_total_tokens: 3000, accumulated_input_tokens: 2500, accumulated_output_tokens: 500 },
      { role: "user", created: S("2026-06-01T10:00:00Z"), content: [{ type: "text", text: "set up the database migrations" }] },
      { role: "assistant", created: S("2026-06-01T10:00:05Z"), content: [{ type: "text", text: "zzassistant ok" }, { type: "toolRequest", id: "tr1", toolCall: { status: "success", value: { name: "developer__shell", arguments: {} } } }] },
      { role: "user", created: S("2026-06-01T10:00:06Z"), content: [{ type: "toolResponse", id: "tr1", toolResult: { status: "success", value: [{ type: "text", text: "zzassistant output" }] } }] },
      { role: "assistant", created: S("2026-06-01T10:00:09Z"), content: [{ type: "text", text: "zzassistant done" }] },
      { role: "user", created: S("2025-06-01T10:00:00Z"), content: [{ type: "text", text: "last year" }] },
      "garbage",
    ]));
    const { p, data } = await run(goose);
    expect(p.prompts).toBe(1);
    expect(p.replies).toBe(2);
    expect(p.tokens).toMatchObject({ input: 2500, output: 500 });
    expect(p.tools).toBe(1);
    expect(data.tools.map((t: any) => t[0])).toContain("Shell");
    expect(data.projects.map((x: any) => x.name)).toContain("api");
  });

  sqliteIt("reads the newer sessions.db", async () => {
    sqlite(join(dataDirs()[0], "goose", "sessions", "sessions.db"), "create table sessions (id TEXT PRIMARY KEY, working_dir TEXT, created_at TIMESTAMP, model_config_json TEXT, session_type TEXT, input_tokens INTEGER, output_tokens INTEGER, accumulated_input_tokens INTEGER, accumulated_output_tokens INTEGER); create table messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content_json TEXT, created_timestamp INTEGER);", [
      ["insert into sessions values (?, ?, ?, ?, ?, ?, ?, ?, ?)", ["db1", "/Users/me/notes", "2026-09-01 10:00:00", JSON.stringify({ model_name: "gpt-4.1", context_limit: 128000 }), "user", 10, 5, 700, 70]],
      ["insert into messages (session_id, role, content_json, created_timestamp) values (?, ?, ?, ?)", ["db1", "user", JSON.stringify([{ type: "text", text: "write release notes" }]), S("2026-09-01T10:00:00Z")]],
      ["insert into messages (session_id, role, content_json, created_timestamp) values (?, ?, ?, ?)", ["db1", "assistant", JSON.stringify([{ type: "text", text: "zzassistant notes" }]), S("2026-09-01T10:00:04Z")]],
      ["insert into messages (session_id, role, content_json, created_timestamp) values (?, ?, ?, ?)", ["db1", "user", "{broken", S("2026-09-01T10:00:05Z")]],
    ]);
    const { p } = await run(goose);
    expect(p.prompts).toBe(1);
    expect(p.replies).toBe(1);
    expect(p.tokens).toMatchObject({ input: 700, output: 70 });
    expect(p.models).toEqual(["gpt-4.1"]);
  });
});

describe("Amp", () => {
  it("reads threads with per-message usage, and the usage ledger when messages carry none", async () => {
    const dir = join(dataDirs()[0], "amp", "threads");
    put(join(dir, "T-abc.json"), {
      v: 5,
      id: "T-abc",
      created: T("2026-07-07T09:00:00Z"),
      env: { initial: { trees: [{ displayName: "webapp", uri: "file:///Users/me/webapp" }] } },
      messages: [
        { role: "user", messageId: 0, content: [{ type: "text", text: "migrate to vite" }], meta: { sentAt: T("2026-07-07T09:00:01Z") } },
        { role: "assistant", messageId: 1, content: [{ type: "text", text: "zzassistant migrating" }, { type: "tool_use", id: "tu1", name: "Bash", input: {} }], usage: { model: "claude-sonnet-4-5", inputTokens: 50, outputTokens: 400, cacheCreationInputTokens: 2000, cacheReadInputTokens: 10000, timestamp: "2026-07-07T09:00:30Z" }, state: { type: "complete", stopReason: "tool_use" } },
        { role: "user", messageId: 2, content: [{ type: "tool_result", toolUseID: "tu1", run: { status: "done", result: "zzassistant output" } }] },
        { role: "assistant", messageId: 3, content: [{ type: "text", text: "zzassistant done" }], usage: { model: "claude-sonnet-4-5", inputTokens: 20, outputTokens: 100, cacheReadInputTokens: 12000, timestamp: "2026-07-07T09:01:00Z" } },
        { role: "user", messageId: 4, content: [{ type: "text", text: "last year" }], meta: { sentAt: T("2025-07-07T09:00:00Z") } },
      ],
    });
    put(join(dir, "T-led.json"), {
      id: "T-led",
      created: T("2026-07-08T09:00:00Z"),
      messages: [
        { role: "user", messageId: 0, content: [{ type: "text", text: "add a footer" }], meta: { sentAt: T("2026-07-08T09:00:01Z") } },
        { role: "assistant", messageId: 1, content: [{ type: "text", text: "zzassistant footer" }] },
      ],
      usageLedger: { events: [{ timestamp: "2026-07-08T09:00:10Z", model: "gpt-5", credits: 0.5, tokens: { input: 300, output: 30 }, toMessageId: 1 }] },
    });
    put(join(dir, "T-bad.json"), "{");
    const { p, data } = await run(amp);
    expect(p.prompts).toBe(2);
    expect(p.replies).toBe(3);
    expect(p.tokens).toMatchObject({ input: 370, output: 530, cacheRead: 22000, cacheWrite: 2000 });
    expect(p.tools).toBe(1);
    expect(p.cost).toBeNull();
    expect(p.models).toEqual(expect.arrayContaining(["claude-sonnet-4-5", "gpt-5"]));
    expect(data.projects.map((x: any) => x.name)).toContain("webapp");
  });
});

describe("Kiro", () => {
  sqliteIt("reads IDE sessions and agent runs, CLI sessions and the CLI database", async () => {
    const ws = Buffer.from("/Users/me/kiroapp").toString("base64");
    const root = join(appDataDirs()[0], "Kiro", "User", "globalStorage", "kiro.kiroagent");
    put(join(root, "workspace-sessions", ws, "sessions.json"), [{ sessionId: "ks1", title: "x", dateCreated: String(T("2026-09-01T10:00:00Z")) }]);
    put(join(root, "workspace-sessions", ws, "ks1.json"), { sessionId: "ks1", selectedModel: "claude-sonnet-4", history: [{ message: { role: "user", content: "create a landing page" } }, { message: { role: "assistant", content: "zzassistant creating" } }] });
    put(join(root, "abc123", "abc123.chat"), { executionId: "ex1", actionId: "act", context: {}, chat: [{ role: "human", content: "zzsystem agent context" }, { role: "bot", content: "zzassistant step 1" }, { role: "tool", content: "zzassistant output" }, { role: "bot", content: "zzassistant step 2" }], metadata: { workflowId: "w", startTime: T("2026-09-01T10:00:05Z"), endTime: T("2026-09-01T10:01:00Z"), modelId: "claude-sonnet-4" } });
    put(join(root, "abc123", "broken.chat"), "{");
    put(join(H, ".kiro", "sessions", "cli", "k2.json"), { session_id: "k2", cwd: "/Users/me/tool", session_state: { rts_model_state: { model_info: { model_id: "claude-opus-4.5" } }, conversation_metadata: { user_turn_metadatas: [{ input_token_count: 4000, output_token_count: 300, cache_read_input_token_count: 1000, cache_write_input_token_count: 0, end_timestamp: "2026-10-01T10:00:10Z" }] } } });
    put(join(H, ".kiro", "sessions", "cli", "k2.jsonl"), jsonl([
      { kind: "Prompt", data: { message_id: "p1", content: [{ kind: "text", data: "fix the flaky ci job" }], meta: { timestamp: S("2026-10-01T10:00:00Z") } } },
      { kind: "AssistantMessage", data: { message_id: "a1", content: [{ kind: "text", data: "zzassistant fixed" }, { kind: "toolUse", data: { name: "fs_write" } }], meta: { timestamp: S("2026-10-01T10:00:09Z") } } },
      { kind: "Prompt", data: { message_id: "p0", content: [{ kind: "text", data: "last year" }], meta: { timestamp: S("2025-10-01T10:00:00Z") } } },
    ]));
    const conv = { conversation_id: "kc1", model_info: { model_id: "claude-sonnet-4.5" }, history: [{ user: { content: { Prompt: { prompt: "list the s3 buckets" } }, timestamp: "2026-11-01T10:00:00Z" }, assistant: { ToolUse: { message_id: "m1", content: "zzassistant listing", tool_uses: [{ id: "t", name: "use_aws" }] } }, request_metadata: { request_start_timestamp_ms: T("2026-11-01T10:00:00Z"), stream_end_timestamp_ms: T("2026-11-01T10:00:04Z") } }] };
    const dbDir = process.platform === "darwin" ? appDataDirs()[0] : dataDirs()[0];
    sqlite(join(dbDir, "kiro-cli", "data.sqlite3"), "create table conversations_v2 (key TEXT, conversation_id TEXT, value TEXT, created_at INTEGER, updated_at INTEGER);", [
      ["insert into conversations_v2 values (?, ?, ?, ?, ?)", ["/Users/me/infra", "kc1", JSON.stringify(conv), 0, 0]],
      ["insert into conversations_v2 values (?, ?, ?, ?, ?)", ["/Users/me/bad", "kc2", "{", 0, 0]],
    ]);
    const { p, calls, data } = await run(kiro);
    expect(p.prompts).toBe(3);
    expect(p.replies).toBe(4);
    expect(p.tokens).toMatchObject({ input: 4000, cacheRead: 1000 });
    expect(p.tokens.output).toBe(300 + est("zzassistant step 1") + est("zzassistant step 2") + est("zzassistant listing"));
    expect(p.tools).toBe(2);
    expect(p.models).toEqual(expect.arrayContaining(["claude-sonnet-4", "claude-opus-4.5", "claude-sonnet-4.5"]));
    expect(calls.prompts.map((x: any) => x.text)).toEqual(expect.arrayContaining(["create a landing page", "fix the flaky ci job", "list the s3 buckets"]));
    expect(data.projects.map((x: any) => x.name)).toEqual(expect.arrayContaining(["kiroapp", "tool"]));
  });
});

describe("Factory Droid", () => {
  it("reads sessions with the settings' token totals", async () => {
    const dir = join(H, ".factory", "sessions", "-Users-me-proj");
    put(join(dir, "d1.jsonl"), jsonl([
      { type: "session_start", id: "d1", title: "x", cwd: "/Users/me/proj" },
      { type: "message", id: "m1", timestamp: "2026-04-04T10:00:00Z", message: { role: "user", content: [{ type: "text", text: "<system-reminder>zzsystem stuff</system-reminder>" }, { type: "text", text: "add pagination to the list" }] } },
      { type: "message", id: "m2", timestamp: "2026-04-04T10:00:05Z", message: { role: "assistant", content: [{ type: "text", text: "zzassistant adding" }, { type: "tool_use", id: "t", name: "Edit", input: {} }] } },
      { type: "message", id: "m3", timestamp: "2026-04-04T10:00:06Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "zzassistant ok" }] } },
      { type: "message", id: "m4", timestamp: "2026-04-04T10:00:09Z", message: { role: "assistant", content: [{ type: "text", text: "zzassistant done" }] } },
      { type: "message", id: "m5", timestamp: "2025-04-04T10:00:09Z", message: { role: "user", content: [{ type: "text", text: "last year" }] } },
      "broken {",
    ]));
    put(join(dir, "d1.settings.json"), { model: "custom:claude-sonnet-4-5", tokenUsage: { inputTokens: 900, outputTokens: 300, cacheCreationTokens: 100, cacheReadTokens: 5000, thinkingTokens: 50 } });
    const { p, data } = await run(droid);
    expect(p.prompts).toBe(1);
    expect(p.replies).toBe(2);
    expect(p.tokens).toMatchObject({ input: 900, output: 300, cacheRead: 5000, cacheWrite: 100, reasoning: 50 });
    expect(p.tools).toBe(1);
    expect(p.models).toEqual(["claude-sonnet-4-5"]);
    expect(data.projects.map((x: any) => x.name)).toContain("proj");
  });
});

describe("LM Studio and Jan", () => {
  it("reads LM Studio conversations: selected user versions, every generated answer", async () => {
    put(join(H, ".lmstudio", "conversations", "1712345678.conversation.json"), {
      name: "x",
      createdAt: T("2026-02-20T20:00:00Z"),
      lastUsedModel: { identifier: "qwen2.5-7b-instruct" },
      messages: [
        { versions: [{ type: "singleStep", role: "user", content: [{ type: "text", text: "summarize this article" }] }], currentlySelected: 0 },
        {
          versions: [
            { type: "multiStep", role: "assistant", steps: [{ type: "contentBlock", stepIdentifier: "s1", content: [{ type: "text", text: "zzassistant summary" }], genInfo: { indexedModelIdentifier: "lmstudio-community/qwen2.5-7b-instruct", stats: { promptTokensCount: 800, predictedTokensCount: 120, totalTokensCount: 920 } } }] },
            { type: "multiStep", role: "assistant", steps: [{ type: "contentBlock", stepIdentifier: "s2", content: [{ type: "text", text: "zzassistant regenerated" }] }] },
          ],
          currentlySelected: 1,
        },
        { versions: [{ type: "singleStep", role: "user", content: [{ type: "text", text: "first draft of a message" }] }, { type: "singleStep", role: "user", content: [{ type: "text", text: "make it shorter please" }] }], currentlySelected: 1 },
      ],
    });
    put(join(H, ".lmstudio", "conversations", "broken.conversation.json"), "{");
    const { p, calls } = await run(lmStudio);
    expect(p.prompts).toBe(2);
    expect(p.replies).toBe(2);
    expect(p.tokens).toMatchObject({ input: 800, output: 120 + est("zzassistant regenerated") });
    expect(calls.prompts.map((x: any) => x.text)).not.toContain("first draft of a message");
    expect(p.models).toEqual(["lmstudio-community/qwen2.5-7b-instruct", "qwen2.5-7b-instruct"]);
  });

  it("reads Jan threads", async () => {
    const dir = join(appDataDirs()[0], "Jan", "data", "threads", "jt1");
    put(join(dir, "thread.json"), { id: "jt1", object: "thread", title: "x", assistants: [{ assistant_id: "jan", model: { id: "llama3.2-3b-instruct" } }], created: T("2026-03-03T10:00:00Z") });
    put(join(dir, "messages.jsonl"), jsonl([
      { id: "m1", object: "thread.message", thread_id: "jt1", role: "user", content: [{ type: "text", text: { value: "translate this to french", annotations: [] } }], created_at: T("2026-03-03T10:00:00Z"), status: "ready" },
      { id: "m2", object: "thread.message", thread_id: "jt1", role: "assistant", content: [{ type: "text", text: { value: "zzassistant bonjour", annotations: [] } }], created_at: T("2026-03-03T10:00:05Z"), metadata: { tokenSpeed: { tokenSpeed: 30, tokenCount: 42 } } },
      { id: "m3", object: "thread.message", thread_id: "jt1", role: "assistant", content: [{ type: "text", text: { value: "zzassistant usage" } }], created_at: T("2026-03-03T10:00:09Z"), metadata: { usage: { prompt_tokens: 100, completion_tokens: 20 } } },
      { id: "m4", role: "user", content: "last year", created_at: T("2025-03-03T10:00:00Z") },
      "garbage",
    ]));
    const { p } = await run(jan);
    expect(p.prompts).toBe(1);
    expect(p.replies).toBe(2);
    expect(p.tokens).toMatchObject({ input: 100, output: 62 });
    expect(p.models).toEqual(["llama3.2-3b-instruct"]);
  });
});

// ---- exports: a tiny zip writer (stored and deflate entries, optional ZIP64 records) ----

function crc32(buf: Buffer) {
  let crc = 0xffffffff;
  for (const b of buf) {
    let c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(files: Record<string, string>, { store = [] as string[], zip64 = false } = {}) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const method = store.includes(name) ? 0 : 8;
    const comp = method === 8 ? zlib.deflateRawSync(data) : data;
    const nameB = Buffer.from(name);
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameB.length, 26);
    locals.push(lh, nameB, comp);
    const extra = zip64 ? Buffer.alloc(12) : Buffer.alloc(0);
    if (zip64) {
      extra.writeUInt16LE(1, 0);
      extra.writeUInt16LE(8, 2);
      extra.writeBigUInt64LE(BigInt(offset), 4);
    }
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(45, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameB.length, 28);
    ch.writeUInt16LE(extra.length, 30);
    ch.writeUInt32LE(zip64 ? 0xffffffff : offset, 42);
    centrals.push(ch, nameB, extra);
    offset += 30 + nameB.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const n = Object.keys(files).length;
  const tail: Buffer[] = [];
  if (zip64) {
    const rec = Buffer.alloc(56);
    rec.writeUInt32LE(0x06064b50, 0);
    rec.writeBigUInt64LE(44n, 4);
    rec.writeUInt16LE(45, 12);
    rec.writeUInt16LE(45, 14);
    rec.writeBigUInt64LE(BigInt(n), 24);
    rec.writeBigUInt64LE(BigInt(n), 32);
    rec.writeBigUInt64LE(BigInt(cd.length), 40);
    rec.writeBigUInt64LE(BigInt(offset), 48);
    const loc = Buffer.alloc(20);
    loc.writeUInt32LE(0x07064b50, 0);
    loc.writeBigUInt64LE(BigInt(offset + cd.length), 8);
    loc.writeUInt32LE(1, 16);
    tail.push(rec, loc);
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(zip64 ? 0xffff : n, 8);
  eocd.writeUInt16LE(zip64 ? 0xffff : n, 10);
  eocd.writeUInt32LE(zip64 ? 0xffffffff : cd.length, 12);
  eocd.writeUInt32LE(zip64 ? 0xffffffff : offset, 16);
  return Buffer.concat([...locals, cd, ...tail, eocd]);
}

const ct = (s: string) => Date.parse(s) / 1000;
const chatgptConversations = [
  {
    title: "Centering",
    id: "conv1",
    conversation_id: "conv1",
    create_time: ct("2026-02-10T10:00:00Z"),
    update_time: ct("2026-02-10T10:10:00Z"),
    default_model_slug: "gpt-4o",
    mapping: {
      root: { id: "root", message: null, parent: null, children: ["sys"] },
      sys: { id: "sys", message: { id: "sys", author: { role: "system" }, create_time: null, content: { content_type: "text", parts: [""] }, metadata: { is_visually_hidden_from_conversation: true } } },
      uc: { id: "uc", message: { id: "uc", author: { role: "user" }, create_time: null, content: { content_type: "user_editable_context", user_profile: "zzsystem profile", user_instructions: "" }, metadata: { is_visually_hidden_from_conversation: true, is_user_system_message: true } } },
      u1: { id: "u1", message: { id: "u1", author: { role: "user" }, create_time: ct("2026-02-10T10:00:01Z"), content: { content_type: "text", parts: ["how do I center a div"] }, metadata: {}, recipient: "all", weight: 1 } },
      a1: { id: "a1", message: { id: "a1", author: { role: "assistant" }, create_time: ct("2026-02-10T10:00:05Z"), content: { content_type: "text", parts: ["zzassistant use flexbox"] }, metadata: { model_slug: "gpt-4o" }, recipient: "all", weight: 1 } },
      a2: { id: "a2", message: { id: "a2", author: { role: "assistant" }, create_time: ct("2026-02-10T10:00:06Z"), content: { content_type: "code", language: "python", text: "print(1)" }, metadata: {}, recipient: "python" } },
      t1: { id: "t1", message: { id: "t1", author: { role: "tool", name: "python" }, create_time: ct("2026-02-10T10:00:07Z"), content: { content_type: "execution_output", text: "zzassistant 1" }, metadata: {} } },
      u2: { id: "u2", message: { id: "u2", author: { role: "user" }, create_time: ct("2026-02-10T10:01:00Z"), content: { content_type: "multimodal_text", parts: [{ content_type: "image_asset_pointer", asset_pointer: "file-service://x" }, "what is in this image"] }, metadata: {}, recipient: "all" } },
      a3: { id: "a3", message: { id: "a3", author: { role: "assistant" }, create_time: ct("2026-02-10T10:01:09Z"), content: { content_type: "text", parts: ["zzassistant a cat"] }, metadata: { model_slug: "o3" }, recipient: "all" } },
      old: { id: "old", message: { id: "old", author: { role: "user" }, create_time: ct("2025-02-10T10:00:00Z"), content: { content_type: "text", parts: ["last year"] }, metadata: {} } },
    },
  },
];
const claudeConversations = [
  {
    uuid: "c1",
    name: "Haiku",
    created_at: "2026-03-01T10:00:00Z",
    updated_at: "2026-03-01T10:05:00Z",
    chat_messages: [
      { uuid: "m1", sender: "human", text: "write a haiku about rust", content: [{ type: "text", text: "write a haiku about rust" }], created_at: "2026-03-01T10:00:00Z", attachments: [], files: [] },
      { uuid: "m2", sender: "assistant", text: "zzassistant borrow checker", content: [{ type: "thinking", thinking: "zzassistant thinking" }, { type: "text", text: "zzassistant borrow checker" }, { type: "tool_use", name: "web_search", input: {} }], created_at: "2026-03-01T10:00:09Z" },
      { uuid: "m3", sender: "human", text: "last year", content: [], created_at: "2025-03-01T10:00:00Z" },
    ],
  },
];

describe("exports (ChatGPT, Claude.ai): zip reader and parsers", () => {
  it("lists and reads stored, deflated and ZIP64 entries", async () => {
    for (const zip64 of [false, true]) {
      const z = makeZip({ "a.txt": "hello stored", "dir/b.json": JSON.stringify({ x: 1 }) }, { store: ["a.txt"], zip64 });
      const entries = listZip(new Uint8Array(z));
      expect(entries.map((e) => e.name)).toEqual(["a.txt", "dir/b.json"]);
      expect(entries[0].method).toBe(0);
      expect(entries[1].method).toBe(8);
      const inflate = async (u8: Uint8Array) => new Uint8Array(zlib.inflateRawSync(u8));
      expect(Buffer.from(await readZipEntry(new Uint8Array(z), entries[0], inflate)).toString()).toBe("hello stored");
      expect(JSON.parse(Buffer.from(await readZipEntry(new Uint8Array(z), entries[1], inflate)).toString())).toEqual({ x: 1 });
    }
    expect(listZip(new Uint8Array(Buffer.from("not a zip at all, sorry")))).toEqual([]);
  });

  it("detects each export and reads it into the accumulator, with estimated tokens", async () => {
    expect(detectExport(["conversations.json", "chat.html", "user.json", "message_feedback.json"])).toBe("chatgpt");
    expect(detectExport(["data/conversations.json", "data/users.json", "data/projects.json"])).toBe("claude");
    expect(detectExport(["conversations.json"])).toBe(null);
    expect(detectExport(["notes.txt", "users.json"])).toBe(null);
    const inflate = (u8: Uint8Array) => new Uint8Array(zlib.inflateRawSync(u8));
    const acc: any = createAccumulator({ year: 2026, now: NOW });
    const gz = makeZip({ "conversations-000.json": JSON.stringify(chatgptConversations.slice(0, 1)), "conversations-001.json": "[]", "chat.html": "<html></html>", "user.json": "{}" });
    expect(await readExportZip(new Uint8Array(gz), acc, inflate)).toMatchObject({ kind: "chatgpt", conversations: 1 });
    const cz = makeZip({ "conversations.json": JSON.stringify(claudeConversations), "users.json": "[]", "projects.json": "[]" });
    expect(await readExportZip(new Uint8Array(cz), acc, inflate)).toMatchObject({ kind: "claude", conversations: 1 });
    readChatGPT(chatgptConversations, acc);
    readClaude(claudeConversations, acc);
    const d = acc.finish();
    const g = d.providers.find((p: any) => p.id === "chatgpt");
    const c = d.providers.find((p: any) => p.id === "claude-ai");
    expect(g).toMatchObject({ prompts: 2, replies: 2, tools: 1, tokenSource: "estimated" });
    expect(g.tokens.output).toBe(est("zzassistant use flexbox") + est("zzassistant a cat"));
    expect(g.models).toEqual(expect.arrayContaining(["gpt-4o", "o3"]));
    expect(c).toMatchObject({ prompts: 1, replies: 1, tools: 1, tokenSource: "estimated" });
    expect(c.tokens).toMatchObject({ output: est("zzassistant borrow checker"), reasoning: est("zzassistant thinking") });
    expect(d.notes.map((n: any) => n.provider)).toEqual(expect.arrayContaining(["chatgpt", "claude-ai"]));
    expect(d.ignored.duplicates).toBeGreaterThan(0);
  });

  it("finds exports in Downloads, Desktop and Documents, and imports a file the person names", async () => {
    put(join(H, "Downloads", "0123456789abcdef0123456789abcdef01234567-2026-03-01-10-00-00.zip"), makeZip({ "conversations.json": JSON.stringify(chatgptConversations), "chat.html": "<html></html>", "user.json": "{}", "message_feedback.json": "[]" }));
    put(join(H, "Downloads", "data-2026-03-02-10-00-00.zip"), makeZip({ "conversations.json": JSON.stringify(claudeConversations), "users.json": "[]", "projects.json": "[]" }));
    put(join(H, "Downloads", "data-not-an-export.zip"), makeZip({ "readme.txt": "hi" }));
    put(join(H, "Downloads", "data-corrupt.zip"), "PK not really");
    put(join(H, "Documents", "claude-export", "conversations.json"), claudeConversations);
    put(join(H, "Documents", "claude-export", "users.json"), []);
    const g = await run(chatgptExports);
    expect(g.sources).toHaveLength(1);
    expect(g.p).toMatchObject({ prompts: 2, replies: 2 });
    const c = await run(claudeExports);
    expect(c.sources).toHaveLength(2);
    expect(c.p).toMatchObject({ prompts: 1, replies: 1 });

    const lone = put(join(H, "elsewhere", "conversations.json"), chatgptConversations);
    const src = await importPath(lone);
    expect(src).toMatchObject({ provider: "chatgpt", form: "json", imported: true });
    old(lone);
    const acc: any = createAccumulator({ year: 2026, now: NOW });
    await chatgptExports.read(src, acc, { since: acc.yearStart });
    expect(acc.finish().providers[0]).toMatchObject({ id: "chatgpt", prompts: 2 });
    const zsrc = await importPath(join(H, "Downloads", "data-2026-03-02-10-00-00.zip"));
    expect(zsrc).toMatchObject({ provider: "claude-ai", form: "zip" });
    expect(await importPath(join(H, "Downloads", "data-not-an-export.zip"))).toBeNull();
    expect(await importPath(join(H, "nothing-here.zip"))).toBeNull();
  });
});

describe("Claude Code", () => {
  const reply = (session: string, id: string, ts: string, usage: object) => ({ parentUuid: null, isSidechain: session !== "s1", cwd: "/w/app", sessionId: "s1", message: { id, type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "zzassistant done" }], usage }, requestId: `req_${id}`, type: "assistant", uuid: `u_${id}`, timestamp: ts });
  const asked = (text: string, ts: string, side = false) => ({ parentUuid: null, isSidechain: side, cwd: "/w/app", sessionId: "s1", type: "user", message: { role: "user", content: text }, uuid: `p_${ts}`, timestamp: ts });

  it("reads sessions, subagents and workflow agents (two folders deeper), counting each reply once", async () => {
    const dir = join(H, ".claude", "projects", "-w-app");
    put(join(dir, "s1.jsonl"), jsonl([asked("make the page faster", "2026-06-01T10:00:00Z"), reply("s1", "m1", "2026-06-01T10:00:05Z", { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50 }), "{broken"]));
    put(join(dir, "s1", "subagents", "agent-a1.jsonl"), jsonl([asked("zzsystem find the slow query", "2026-06-01T10:01:00Z", true), reply("a1", "m2", "2026-06-01T10:01:05Z", { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 300, cache_creation_input_tokens: 0 })]));
    put(join(dir, "s1", "subagents", "workflows", "wf_1a2b3c", "agent-w1.jsonl"), jsonl([asked("zzsystem review the diff", "2026-06-01T10:02:00Z", true), reply("w1", "m3", "2026-06-01T10:02:05Z", { input_tokens: 3, output_tokens: 4, cache_read_input_tokens: 5000, cache_creation_input_tokens: 7 })]));
    put(join(dir, "s0.jsonl"), jsonl([reply("s1", "m0", "2025-12-30T10:00:00Z", { input_tokens: 99, output_tokens: 99 })]));
    const { sources, data, p } = await run(claudeCode);
    expect(sources[0].files.length).toBe(4);
    expect(data.totals.prompts).toBe(1);
    expect(data.totals.replies).toBe(3);
    expect(p.tokens).toMatchObject({ input: 14, output: 26, cacheRead: 6300, cacheWrite: 57, total: 6397 });
  });
});

describe("an empty machine", () => {
  it("gives no sources and no errors from any collector", async () => {
    expect(COLLECTORS.length).toBeGreaterThanOrEqual(25);
    for (const c of COLLECTORS) {
      expect(typeof c.provider).toBe("string");
      expect(typeof c.discover).toBe("function");
      expect(typeof c.read).toBe("function");
      expect(await c.discover()).toEqual([]);
    }
    const { discover, collect } = await import("../src/collect/index.mjs");
    expect(await discover()).toEqual([]);
    const data = await collect({ year: 2026, sources: [] });
    expect(data.totals.prompts).toBe(0);
  });

  it("runs the whole scan over a home with several tools", async () => {
    in2026(put(join(H, ".continue", "sessions", "cs2.json"), { sessionId: "cs2", history: [{ message: { role: "user", content: "hello there" } }, { message: { role: "assistant", content: "zzassistant hi" } }] }));
    put(join(dataDirs()[0], "goose", "sessions", "g.jsonl"), jsonl([{ working_dir: "/x/y" }, { role: "user", created: S("2026-06-01T10:00:00Z"), content: [{ type: "text", text: "set up ci" }] }]));
    const { discover, collect } = await import("../src/collect/index.mjs");
    const sources = await discover();
    expect(sources.map((s: any) => s.provider).sort()).toEqual(["continue", "goose"]);
    const data = await collect({ year: 2026, sources });
    expect(data.totals.prompts).toBe(2);
    expect(data.sources.every((s: any) => s.status === "read")).toBe(true);
  });
});

describe("forEachLine: long lines, compressed files", () => {
  it("joins a line that spans many chunks once, and drops only lines over the limit", async () => {
    const { forEachLine } = await import("../src/collect/fsutil.mjs");
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { gzipSync } = await import("node:zlib");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "gw-lines-"));
    try {
      const long = `{"type":"x","pad":"${"a".repeat(5 * 1024 * 1024)}"}`;
      const text = `{"n":1}\n${long}\n\n{"n":2}\n{"n":3}`;
      for (const [name, body] of [["plain.jsonl", Buffer.from(text)], ["packed.jsonl.gz", gzipSync(text)]] as const) {
        const p = join(dir, name);
        writeFileSync(p, body);
        const seen: number[] = [];
        let bytes = 0;
        const r = await forEachLine(p, (buf: Buffer, s: number, e: number) => seen.push(e - s), { onBytes: (n: number) => (bytes += n) });
        expect(r, name).toEqual({ lines: 4, skipped: 0 });
        expect(seen, name).toEqual([7, long.length, 7, 7]);
        expect(bytes, name).toBe(name.endsWith(".gz") ? text.length : body.length);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
