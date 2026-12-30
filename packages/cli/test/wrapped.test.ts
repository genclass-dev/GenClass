// `genclass wrapped`: it asks before reading, never prints a line of a message, keeps its copy readable by this user
// only and hands the year to the browser in the address fragment (never to a server).
import { readFileSync, statSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { boxLines, cardRows, packData, packForUrl, parseWrappedArgs, wrapped, WRAPPED_HELP } from "../src/wrapped.mjs";
import { persona } from "../../wrapped/test/personas.mjs";
import * as core from "../../wrapped/src/core/index.mjs";
import { isolate, tempDir } from "./helpers.js";

isolate();

const unpack = (s: string) => JSON.parse(inflateRawSync(Buffer.from(s.replace(/^1\./, ""), "base64url")).toString("utf8"));

/** Runs the command with stand-ins; returns the exit code, what it printed and what it did. */
async function run(argv: string[], { data = persona("heavy"), sources = [{ provider: "claude-code", label: "Claude Code", files: ["a.jsonl"], bytes: 2048 }], answer = true, opens = true } = {}) {
  const printed: string[] = [];
  vi.spyOn(process.stdout, "write").mockImplementation((s: any) => (printed.push(String(s)), true));
  vi.spyOn(process.stderr, "write").mockImplementation((s: any) => (printed.push(String(s)), true));
  const dir = tempDir("genclass-wrapped-");
  const collect = vi.fn(async (o: any) => {
    o.onProgress?.({ provider: "claude-code", bytes: 1024, bytesTotal: 2048, tokens: 5, prompts: 1 });
    return data;
  });
  const asked: string[] = [];
  const opened: string[] = [];
  const code = await wrapped(argv, {
    core,
    collector: { discover: async () => sources, collect, PROVIDER_NAMES: [{ id: "claude-code", name: "Claude Code" }, { id: "codex", name: "Codex" }] },
    agree: async (q: string) => (asked.push(q), answer),
    openBrowser: (url: string) => (opened.push(url), opens),
    dir,
  });
  vi.restoreAllMocks();
  return { code, text: printed.join(""), collect, asked, opened, dir };
}

describe("genclass wrapped", () => {
  it("parses its flags", () => {
    expect(parseWrappedArgs(["--yes", "--year", "2025", "--import", "a.zip", "--import", "b.zip", "--no-quotes"]).o).toMatchObject({ yes: true, year: 2025, import: ["a.zip", "b.zip"], noQuotes: true });
    expect(parseWrappedArgs(["--bogus"]).error).toBeTruthy();
    expect(WRAPPED_HELP).toContain("npx genclass wrapped");
  });

  it("reads nothing until the person says yes", async () => {
    const r = await run([], { answer: false });
    expect(r.asked).toEqual(["Read them?"]);
    expect(r.collect).not.toHaveBeenCalled();
    expect(r.code).toBe(0);
    expect(r.text).toContain("Nothing was read.");
    expect(existsSync(join(r.dir, `wrapped-${new Date().getFullYear()}.json`))).toBe(false);
  });

  it("says what it found and that nothing is uploaded, then opens the year in the address fragment", async () => {
    const data = persona("heavy");
    const r = await run([], { data });
    expect(r.code).toBe(0);
    expect(r.text).toContain("Found on this computer");
    expect(r.text).toContain("Claude Code");
    expect(r.text).toContain("Not found: Codex.");
    expect(r.text).toContain("nothing is uploaded");
    expect(r.opened.length).toBe(1);
    const [base, frag] = r.opened[0].split("#");
    expect(base).toBe("https://genclass.dev/wrapped/me");
    expect(unpack(frag).year).toBe(data.year);
    // the summary never prints a line of the person's messages
    for (const q of data.quotes ?? []) expect(r.text.includes(q.text), q.text).toBe(false);
    const saved = join(r.dir, `wrapped-${new Date().getFullYear()}.json`);
    expect(JSON.parse(readFileSync(saved, "utf8")).year).toBe(data.year);
    if (process.platform !== "win32") expect(statSync(saved).mode & 0o777).toBe(0o600);
  });

  it("--no-quotes keeps no lines of messages", async () => {
    const r = await run(["--yes", "--no-quotes", "--no-browser"]);
    expect(r.collect.mock.calls[0][0].quotes).toBe(false);
    expect(r.opened).toEqual([]);
    expect(r.text).toContain("wrapped/me and drop this file");
  });

  it("GENCLASS_WRAPPED_URL points the page elsewhere (a local preview)", async () => {
    process.env.GENCLASS_WRAPPED_URL = "http://127.0.0.1:4320/wrapped";
    try {
      const r = await run(["--yes"]);
      expect(r.opened[0].startsWith("http://127.0.0.1:4320/wrapped/me#1.")).toBe(true);
    } finally {
      delete process.env.GENCLASS_WRAPPED_URL;
    }
  });

  it("with no AI history it says where it looked and how to use an export", async () => {
    const r = await run([], { sources: [] });
    expect(r.code).toBe(1);
    expect(r.text).toContain("No AI tool history found");
    expect(r.text).toContain("npx genclass wrapped --import");
    expect(r.collect).not.toHaveBeenCalled();
  });

  it("--import reads the export it names (the real collector, nothing else on this machine looked at)", async () => {
    const { collect } = await import("../../wrapped/src/collect/index.mjs");
    const exp = join(tempDir("genclass-wrapped-export-"), "conversations.json");
    const at = "2026-03-01T10:00:00Z";
    writeFileSync(exp, JSON.stringify([{ uuid: "c1", name: "Haiku", created_at: at, updated_at: at, chat_messages: [{ uuid: "m1", sender: "human", text: "write a haiku about rust", content: [{ type: "text", text: "write a haiku about rust" }], created_at: at }, { uuid: "m2", sender: "assistant", text: "borrow checker", content: [{ type: "text", text: "borrow checker" }], created_at: at }] }]));
    const printed: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((s: any) => (printed.push(String(s)), true));
    const code = await wrapped(["--yes", "--json", "--year", "2026", "--import", exp], { core, collector: { discover: async () => [], collect, PROVIDER_NAMES: [] }, openBrowser: () => false, dir: tempDir("genclass-wrapped-") });
    vi.restoreAllMocks();
    expect(code).toBe(0);
    const data = JSON.parse(printed.join("").trim());
    expect(data.totals).toMatchObject({ prompts: 1, replies: 1 });
    expect(data.sources).toEqual([expect.objectContaining({ provider: "claude-ai", status: "read" })]);
  });

  it("--json prints the data and nothing else", async () => {
    const r = await run(["--yes", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.text.trim()).year).toBe(persona("heavy").year);
    expect(r.opened).toEqual([]);
  });

  it("--last reopens the saved year, or says there is none", async () => {
    const none = await run(["--last"]);
    expect(none.code).toBe(1);
    expect(none.text).toContain("no saved Wrapped");
  });

  it("packs the data for an address, trimming quotes when it is too long", () => {
    const data = persona("heavy");
    expect(unpack(packData(data))).toEqual(JSON.parse(JSON.stringify(data)));
    const big = { ...data, quotes: Array.from({ length: 400 }, (_, i) => ({ id: `q${i}`, cat: `c${i % 3}`, text: `${i} ${"zq".repeat(200)}${Math.sin(i)}` })) };
    const full = packData(big).length;
    const packed = packForUrl(big, full - 1);
    expect(packed).toBeTruthy();
    expect(unpack(packed!).quotes.length).toBe(6);
    expect(packForUrl(big, full)).toBe(packData(big));
    expect(packForUrl(big, 10)).toBeNull();
  });

  it("the summary box fits the terminal", () => {
    const view = core.buildWrapped(persona("multi"), { intensity: "cook" });
    const rows = cardRows(view, core);
    for (const w of [58, 80]) for (const l of boxLines(rows, w)) expect(l.replace(/\u001b\[[0-9;]*m/g, "").length).toBeLessThanOrEqual(w);
    const text = boxLines(rows, 80).join("\n");
    expect(text).toContain(view.character.name);
    expect(text).not.toMatch(/undefined|NaN/);
    // a light year's water is not rounded to zero
    const light = boxLines(cardRows(core.buildWrapped(persona("barely"), { intensity: "cook" }), core), 80).join("\n");
    expect(light).not.toMatch(/Water \(est\.\)\s+0 L/);
  });
});
