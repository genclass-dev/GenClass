// `genclass wrapped`: AI Wrapped, a year of AI use read from this machine's own records (Claude Code, Codex, Cursor,
// Gemini CLI, OpenCode, Ollama and more; ChatGPT and Claude exports with --import), turned into a story in the browser.
//
// Invariants:
// - Nothing is read before the person says yes (or passed --yes), and the question lists exactly what will be read.
// - Nothing is uploaded. The result goes to the browser in the address's fragment (the part after #, which browsers
//   never send to a server) and to ~/.genclass/wrapped/wrapped-<year>.json, readable by this user only. Publishing a
//   card is a separate step on the page, with only what the person selects.
// - Message text never reaches the terminal: the summary prints counts, the character and one roast built from counts.
// - Progress is real: every number on the progress line is what has been read so far; the jokes react to it.
// - No account, no sign-in, no network.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { deflateRawSync } from "node:zlib";
import { c, err, interactive, out, sym } from "../../runtime/bin/lib/ui.mjs";
import { openBrowser } from "./actions.mjs";
import { agree, clean, fitLine, visible, width, wrap } from "./tui.mjs";

const PAGE = () => process.env.GENCLASS_WRAPPED_URL || "https://genclass.dev/wrapped";
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const tty = () => !!process.stdout.isTTY;

const BOOL = { yes: "yes", y: "yes", json: "json", "no-browser": "noBrowser", "no-quotes": "noQuotes", print: "print", help: "help", h: "help", last: "last" };
const VALUE = { year: "year", import: "import", only: "only", out: "out", intensity: "intensity" };

/** The command's own flags; --import can be given more than once. */
export function parseWrappedArgs(argv) {
  const o = { import: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const key = a.startsWith("-") ? (eq > 0 ? a.slice(0, eq) : a).replace(/^--?/, "") : null;
    if (key && BOOL[key] && eq < 0) o[BOOL[key]] = true;
    else if (key && VALUE[key]) {
      const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "") return { o, error: `--${key} needs a value` };
      if (key === "import") o.import.push(v);
      else o[VALUE[key]] = v;
    } else if (key === "cwd") i++;
    else return { o, error: `unknown option ${a}` };
  }
  if (o.year !== undefined) {
    const y = Number(o.year);
    if (!Number.isInteger(y) || y < 2022 || y > new Date().getFullYear()) return { o, error: `--year must be a year from 2022 to ${new Date().getFullYear()}` };
    o.year = y;
  }
  return { o };
}

export const WRAPPED_HELP = [
  "genclass wrapped: your year in AI, read on this computer.",
  "",
  "  npx genclass wrapped",
  "      find your AI tools, ask, read, open your Wrapped",
  "  npx genclass wrapped --yes",
  "      read without asking (a script, a coding agent)",
  "  npx genclass wrapped --import ~/Downloads/export.zip",
  "      add a ChatGPT or Claude data export",
  "  npx genclass wrapped --last",
  "      open the last one again, without reading",
  "",
  "Options:",
  "  --year 2026           another year",
  "  --only codex,cursor   only these tools",
  "  --no-quotes           keep no lines of your messages",
  "  --no-browser          open nothing, say where it is",
  "  --json                print the data and nothing else",
  "  --out <file>          also save the data here",
  "",
  "Nothing is uploaded. Your Wrapped opens at",
  "genclass.dev/wrapped with the data in the part of the",
  "address browsers never send. You choose what, if",
  "anything, to share.",
].join("\n");

/** Where results are kept. */
export function wrappedDir() {
  return join(homedir(), ".genclass", "wrapped");
}

/** The data, packed for the page's address fragment: "1." + base64url(deflate-raw(JSON)). */
export function packData(data) {
  return `1.${deflateRawSync(Buffer.from(JSON.stringify(data)), { level: 9 }).toString("base64url")}`;
}

/** Data small enough for an address: quotes are trimmed to the best few per kind if it is too long. */
export function packForUrl(data, max = 60_000) {
  let packed = packData(data);
  if (packed.length <= max) return packed;
  const keep = new Map();
  const quotes = (data.quotes ?? []).filter((q) => {
    const n = keep.get(q.cat) ?? 0;
    keep.set(q.cat, n + 1);
    return n < 2;
  });
  packed = packData({ ...data, quotes });
  return packed.length <= max ? packed : null;
}

const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : b >= 1e3 ? `${Math.round(b / 1e3)} KB` : `${b} B`);

function title(year) {
  const word = `AI WRAPPED '${String(year).slice(-2)}`;
  if (!tty() || process.env.NO_COLOR) return `  ${word}`;
  const cols = [[255, 77, 141], [255, 182, 39], [91, 212, 106], [63, 169, 255], [179, 107, 255]];
  let s = "";
  [...word].forEach((ch, i) => {
    const [r, g, b] = cols[i % cols.length];
    s += `\u001b[1;38;2;${r};${g};${b}m${ch}`;
  });
  return `  ${s}\u001b[0m`;
}

const para = (text, indent = "  ", paint = (s) => s) => {
  for (const l of wrap(text, width() - 2 - indent.length)) out(`${indent}${paint(l)}`);
};

/**
 * Runs the command. `deps` lets tests swap the collectors, the browser and the question.
 * @returns {Promise<number>} exit code
 */
export async function wrapped(argv, deps = {}) {
  const { o, error } = parseWrappedArgs(argv);
  if (error) {
    err(`genclass wrapped: ${error}\n\n${WRAPPED_HELP}`);
    return 2;
  }
  if (o.help) {
    out(WRAPPED_HELP);
    return 0;
  }
  const core = deps.core ?? (await import("../../wrapped/src/core/index.mjs"));
  const collector = deps.collector ?? (await import("../../wrapped/src/collect/index.mjs"));
  const open = deps.openBrowser ?? openBrowser;
  const ask = deps.agree ?? agree;
  const year = o.year ?? new Date().getFullYear();
  const dir = deps.dir ?? wrappedDir();
  const saved = join(dir, `wrapped-${year}.json`);

  if (o.last) {
    if (!existsSync(saved)) {
      err(`genclass wrapped: no saved Wrapped for ${year} yet. Run npx genclass wrapped first.`);
      return 1;
    }
    const data = JSON.parse(readFileSync(saved, "utf8"));
    return show(data, { o, core, open, saved });
  }

  if (!o.json) {
    out();
    out(title(year));
    out(`  ${c.gray("We checked your token usage. We have concerns.")}`);
    out();
  }

  // 1. what is on this machine
  const only = o.only ? o.only.split(",").map((s) => s.trim()).filter(Boolean) : null;
  const found = await collector.discover({ only });
  const imports = [];
  for (const f of o.import) {
    const p = resolve(f.replace(/^~(?=$|\/)/, homedir()));
    if (!existsSync(p)) {
      err(`genclass wrapped: ${f} does not exist`);
      return 2;
    }
    imports.push(p);
  }
  const missing = (collector.PROVIDER_NAMES ?? []).filter((n) => !found.some((s) => s.provider === n.id)).map((n) => n.name);
  if (!found.length && !imports.length) {
    if (o.json) out(JSON.stringify({ error: "no AI tool history found" }));
    else {
      para("No AI tool history found on this computer.", "  ", c.yellow);
      para(`Looked for: ${(collector.PROVIDER_NAMES ?? []).map((n) => n.name).join(", ")}.`, "  ", c.gray);
      out();
      para("Using ChatGPT or Claude in the browser? Export your data (Settings, Data controls, Export) and run:", "  ");
      out(`    ${c.cyan("npx genclass wrapped --import ~/Downloads/<export>.zip")}`);
      para(`Or drop the export on ${PAGE().replace(/^https?:\/\//, "")}/me: it is read in your browser.`, "  ", c.gray);
      out();
    }
    return 1;
  }
  if (!o.json) {
    out(`  ${c.bold("Found on this computer")}`);
    const byLabel = new Map();
    for (const s of found) {
      const k = s.label;
      const v = byLabel.get(k) ?? { files: 0, bytes: 0 };
      v.files += s.files?.length ?? 0;
      v.bytes += s.bytes ?? 0;
      byLabel.set(k, v);
    }
    for (const [label, v] of byLabel) out(`  ${c.green(sym.ok)} ${label.padEnd(26)} ${c.gray(`${v.files ? `${v.files.toLocaleString("en-US")} files, ` : ""}${size(v.bytes)}`)}`);
    for (const p of imports) out(`  ${c.green(sym.ok)} ${clean(p.split(/[\\/]/).pop(), 30).padEnd(26)} ${c.gray("export")}`);
    if (missing.length) para(`Not found: ${missing.join(", ")}.`, "  ", c.gray);
    out();
    para("Everything is read here, on this computer, and nothing is uploaded. Your messages are read to count them and spot patterns; a few funny lines are kept for you to approve before anything can be shared (--no-quotes keeps none).", "  ", c.gray);
    out();
  }

  // 2. permission
  if (!o.yes) {
    if (!interactive() && !deps.agree) {
      if (o.json) out(JSON.stringify({ error: "needs --yes to read without a terminal", sources: found.map((s) => s.label) }));
      else para("Run it with --yes to read these without being asked: npx genclass wrapped --yes", "  ");
      return 2;
    }
    const yes = await ask("Read them?", true);
    if (!yes) {
      out(`  ${c.gray("Nothing was read.")}`);
      return 0;
    }
    out();
  }

  // 3. read, with real progress and jokes that react to it
  const started = Date.now();
  let tick = 0;
  let last = null;
  let lastJoke = "";
  let jokeAt = 0;
  let timer = null;
  const draw = () => {
    if (!last) return;
    const now = Date.now();
    if (now - jokeAt > 1800 || !lastJoke) {
      lastJoke = core.loadingLine ? core.loadingLine(last, tick++) : "Reading";
      jokeAt = now;
    }
    const nums = `${size(last.bytes ?? 0)} · ${core.fmtTokens ? core.fmtTokens(last.tokens ?? 0) : last.tokens} tokens · ${(last.prompts ?? 0).toLocaleString("en-US")} messages`;
    if (tty()) {
      // the numbers first: on a narrow window the joke is what gets cut, never what has been read
      process.stdout.write(`\r\u001b[2K  ${c.magenta(FRAMES[tick % FRAMES.length])} ${fitLine(`${nums}  ${c.gray(lastJoke)}`)}`);
    }
  };
  const onProgress = (p) => {
    last = p;
    if (!tty() && !o.json && (!jokeAt || Date.now() - jokeAt > 4000)) {
      jokeAt = Date.now();
      // session files can grow while they are read (an open Claude Code session writes to its own): the total is at
      // least what has been read
      out(`  ${sym.dot} ${p.label ?? p.provider ?? "Reading"}: ${size(p.bytes ?? 0)} of ${size(Math.max(p.bytesTotal ?? 0, p.bytes ?? 0))}, ${(p.prompts ?? 0).toLocaleString("en-US")} messages`);
    }
  };
  if (tty() && !o.json) {
    timer = setInterval(() => {
      tick++;
      draw();
    }, 110);
    timer.unref?.();
  }
  let data;
  try {
    data = await collector.collect({ year, sources: found, onProgress, quotes: !o.noQuotes, imports });
  } finally {
    if (timer) {
      clearInterval(timer);
      process.stdout.write("\r\u001b[2K");
    }
  }
  if (!o.json) {
    const read = (data.sources ?? []).filter((s) => s.status === "read" || s.status === "partial").length;
    out(`  ${c.green(sym.ok)} Read ${size(data.scan?.bytes ?? 0)} from ${read} ${read === 1 ? "source" : "sources"} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    for (const s of (data.sources ?? []).filter((x) => x.status === "failed")) out(`  ${c.yellow(sym.warn)} ${clean(s.label, 40)}: ${clean(s.note ?? "could not be read", 80)}`);
  }

  // 4. keep it, readable by this user only
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(saved, JSON.stringify(data), { mode: 0o600 });
    chmodSync(saved, 0o600);
  } catch {
    /* a read-only home: the browser still gets it */
  }
  if (o.out) writeFileSync(resolve(o.out), JSON.stringify(data, null, 2), { mode: 0o600 });
  return show(data, { o, core, open, saved });
}

/** The terminal summary and the browser. */
function show(data, { o, core, open, saved }) {
  if (o.json) {
    out(JSON.stringify(data));
    return 0;
  }
  const view = core.buildWrapped(data, { intensity: o.intensity ?? "cook" });
  out();
  for (const l of boxLines(cardRows(view, core), width() - 2)) out(`  ${l}`);
  out();
  const packed = packForUrl(data);
  const url = packed ? `${PAGE()}/me#${packed}` : `${PAGE()}/me`;
  const opened = !o.noBrowser && !o.print && open(url, {});
  if (opened) out(`  ${c.green(sym.ok)} Opening your Wrapped in the browser`);
  else out(`  ${c.bold("Your Wrapped")}`);
  if (!opened || !packed) {
    para(`Open ${PAGE()}/me and drop this file on the page (it is read in the browser, not uploaded):`, "  ");
    out(`    ${c.cyan(saved)}`);
  } else para(`Saved at ${saved}. Open it again any time: npx genclass wrapped --last`, "  ", c.gray);
  out();
  return 0;
}

/** The summary card's rows: counts, the character and one roast made from counts (never a line of a message). */
export function cardRows(view, core) {
  const s = view.s;
  const f = core;
  const rows = [[`AI WRAPPED ${s.year}`, (t) => c.bold(t)], ""];
  if (s.tokens > 0 && !s.tokensMissing) rows.push([`${f.fmtTokens(s.tokens)} tokens${s.tokensEstimated ? " (estimated)" : ""}`, (t) => c.bold(c.magenta(t))]);
  else rows.push([`${f.fmtNum(s.prompts)} messages`, (t) => c.bold(c.magenta(t))]);
  const ch = view.character;
  if (ch) {
    rows.push("");
    rows.push([ch.name, (t) => c.bold(c.yellow(t))]);
    if (ch.rarityLabel) rows.push([`${ch.rarityLabel} · ${ch.class ?? ""}`.replace(/ · $/, ""), (t) => c.gray(t)]);
    if (ch.title) rows.push(ch.title);
  }
  rows.push("");
  const line = (k, v) => rows.push({ k, v });
  if (s.topModelName) line("Favourite model", s.topModelName);
  if (s.topProviderName && s.providerCount > 1) line("Favourite tool", s.topProviderName);
  if (s.conversations) line("Conversations", f.fmtNum(s.conversations));
  if (s.prompts) line("You typed", `${f.fmtNum(s.prompts)} messages`);
  if (Number.isInteger(s.peakHour)) line("Peak hour", f.fmtHour(s.peakHour));
  if (s.peakMonthName) line("Most active", s.peakMonthName);
  if (s.longestStreak > 1) line("Longest streak", `${s.longestStreak} days`);
  if (view.money?.ok) line("API-equivalent", f.fmtMoney(view.money.usd));
  // a light year's water is a fraction of a litre: shown as such, never rounded to 0
  const amt = (v) => (v >= 1 ? f.fmtNum(Math.round(v)) : v > 0 && v < 0.01 ? "<0.01" : String(Math.round(v * 100) / 100));
  if (view.env?.ok) line("Water (est.)", `${amt(view.env.waterL.mid)} L (${amt(view.env.waterL.low)} to ${amt(view.env.waterL.high)})`);
  const roast = (view.roasts ?? []).find((r) => !r.personal);
  if (roast) {
    rows.push("");
    rows.push([roast.text, (t) => c.cyan(t)]);
  }
  return rows;
}

/** Fits `text` into a box of `w` columns (for the terminal card). */
export function boxLines(rows, w) {
  const inner = Math.max(20, w - 4);
  const top = `${c.gray("┌" + "─".repeat(inner + 2) + "┐")}`;
  const bot = `${c.gray("└" + "─".repeat(inner + 2) + "┘")}`;
  const lines = [top];
  for (const r of rows) {
    if (r === "") {
      lines.push(`${c.gray("│")} ${" ".repeat(inner)} ${c.gray("│")}`);
      continue;
    }
    // a label and its value: the values line up in one column when the row fits (clean() folds runs of spaces)
    if (r && typeof r === "object" && !Array.isArray(r)) {
      const text = `${clean(r.k, 40).padEnd(17)}${clean(r.v, 200)}`;
      for (const l of visible(text) <= inner ? [text] : wrap(text, inner)) lines.push(`${c.gray("│")} ${l}${" ".repeat(Math.max(0, inner - visible(l)))} ${c.gray("│")}`);
      continue;
    }
    const parts = typeof r === "string" ? [[r, (s) => s]] : [r];
    for (const [t, paint] of parts) {
      for (const l of wrap(clean(t, 600), inner)) lines.push(`${c.gray("│")} ${paint(l)}${" ".repeat(Math.max(0, inner - visible(l)))} ${c.gray("│")}`);
    }
  }
  lines.push(bot);
  return lines;
}
