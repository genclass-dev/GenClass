// Where the web app's data comes from, all inside the browser:
// - the address fragment the CLI opens (#1.<base64url deflate-raw JSON>): fragments are never sent to a server, and
//   the app removes it from the address bar and history as soon as it is read;
// - a file the person drops or picks: the CLI's saved wrapped-<year>.json, or a ChatGPT or Claude data export (.zip or
//   conversations.json), parsed here with core/exports.mjs;
// - the clearly labelled sample, generated from a fixed seed (never presented as anyone's real year).
//
// Invariants: nothing here makes a network request. Every number the progress screen shows is what has really been
// read so far.

import { createAccumulator } from "../core/model.mjs";
import { rng } from "../core/format.mjs";

const b64urlToBytes = (s) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
};

/** Inflate raw deflate bytes with the browser's own DecompressionStream. */
export async function inflateRaw(u8) {
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([u8]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** WrappedData from a packed fragment ("1.<...>"), or null when it is not one. */
export async function unpack(fragment) {
  const m = /^#?1\.([A-Za-z0-9_-]+)$/.exec(fragment ?? "");
  if (!m) return null;
  const json = new TextDecoder().decode(await inflateRaw(b64urlToBytes(m[1])));
  return checkData(JSON.parse(json));
}

/** A WrappedData object, sanity-checked enough that the story cannot crash on it; throws a readable error. */
export function checkData(d) {
  if (!d || typeof d !== "object") throw new Error("That file is not a Wrapped file.");
  if (d.v !== 1 || !d.totals || !Array.isArray(d.providers)) throw new Error("That file is not a Wrapped file (or it is from a newer version).");
  return d;
}

/**
 * Read a dropped or picked file. Returns WrappedData. `onProgress({ phase, bytes, total, note })` gets real progress.
 * @param {File} file
 */
export async function readFile(file, onProgress = () => {}, { year } = {}) {
  const total = file.size;
  onProgress({ phase: "read", bytes: 0, total, note: `Opening ${file.name}` });
  const buf = new Uint8Array(await file.arrayBuffer());
  onProgress({ phase: "read", bytes: total, total, note: `Read ${file.name}` });
  const isZip = buf[0] === 0x50 && buf[1] === 0x4b;
  if (!isZip) {
    let json;
    try {
      json = JSON.parse(new TextDecoder().decode(buf));
    } catch {
      throw new Error("That file is not JSON or a ZIP. Drop your wrapped file, or a ChatGPT or Claude export.");
    }
    if (json && json.v === 1 && json.totals) return checkData(json);
    return fromExportJson(json, file.name, onProgress, year);
  }
  const ex = await import("../core/exports.mjs");
  const acc = createAccumulator({ year: year ?? new Date().getFullYear(), quotes: true });
  onProgress({ phase: "analyze", bytes: total, total, note: "Unzipping the export" });
  const r = await ex.readExportZip(buf, acc, inflateRaw);
  if (!r.kind || !r.conversations) throw new Error(r.skipped ? "That export's conversations file is too large to read in a browser tab. Run npx genclass wrapped --import <file> instead." : "No conversations in that ZIP. Is it a ChatGPT or Claude data export?");
  onProgress({ phase: "analyze", bytes: total, total, note: `Read ${r.conversations.toLocaleString("en-US")} ${r.kind === "chatgpt" ? "ChatGPT" : "Claude"} conversations` });
  return acc.finish();
}

async function fromExportJson(json, name, onProgress, year) {
  const ex = await import("../core/exports.mjs");
  const acc = createAccumulator({ year: year ?? new Date().getFullYear(), quotes: true });
  const r = ex.readExportJson(json, acc);
  if (!r.kind) throw new Error("That JSON is not a Wrapped file or an export's conversations.json.");
  onProgress({ phase: "analyze", note: `Read ${r.conversations.toLocaleString("en-US")} conversations from ${name}` });
  return acc.finish();
}

const SAMPLE_PROMPTS = [
  "can you make the landing page pop more",
  "fix the failing test",
  "still broken",
  "why did you delete the migration",
  "ok ship it",
  "add dark mode",
  "make it better",
  "refactor the auth module so it is easier to test",
  "explain this stack trace to me like I am tired",
  "one more thing: the button should be blue",
  "build me a CRM for dog walkers",
  "no, I said the OTHER file",
  "thanks!",
  "please write tests for the checkout flow",
  "rewrite the whole thing in Rust",
  "why is the build red again",
  "what does this regex do",
  "summarize this PR for the team",
  "can you check if the API handles pagination",
  "PLEASE stop adding comments everywhere",
];

/**
 * The sample year: a fictional heavy user of two coding agents, generated from a fixed seed through the same
 * accumulator a real scan uses, so the sample shows every chapter. Marked `sample: true` everywhere it is shown.
 */
export function sampleData(year = new Date().getFullYear()) {
  const r = rng(20261205);
  const now = new Date(year, 11, 4, 23).getTime();
  const acc = createAccumulator({ year, now, quotes: true });
  const models = [["claude-code", "claude-opus-5-5", 0.62], ["claude-code", "claude-sonnet-5-5", 0.14], ["codex", "gpt-5.6-sol", 0.2], ["gemini-cli", "gemini-3.8-flash", 0.04]];
  let sess = 0;
  for (let day = 0; day < 338; day++) {
    const date = new Date(year, 0, 1 + day);
    const busy = r() < (date.getDay() === 0 ? 0.35 : 0.78);
    if (!busy) continue;
    const sessions = 1 + Math.floor(r() * 3);
    for (let k = 0; k < sessions; k++) {
      sess++;
      const late = r() < 0.32;
      const hour = late ? (22 + Math.floor(r() * 5)) % 24 : 9 + Math.floor(r() * 10);
      const start = new Date(year, 0, 1 + day + (late && hour < 5 ? 1 : 0), hour, Math.floor(r() * 60)).getTime();
      const pickM = r();
      let acc2 = 0;
      const [provider, model] = models.find(([, , w]) => (acc2 += w) >= pickM) ?? models[0];
      const prompts = 3 + Math.floor(r() * 14);
      let ts = start;
      for (let i = 0; i < prompts; i++) {
        const text = SAMPLE_PROMPTS[Math.floor(r() * SAMPLE_PROMPTS.length)];
        acc.prompt({ provider, session: `s${sess}`, ts, text, project: ["dogwalk-crm", "landing", "api"][sess % 3] });
        const turns = 2 + Math.floor(r() * 9);
        for (let j = 0; j < turns; j++) {
          ts += 4000 + Math.floor(r() * 40000);
          const ctx = 20_000 + Math.floor(r() * 140_000);
          acc.reply({ provider, session: `s${sess}`, ts, model, input: 300 + Math.floor(r() * 3000), cacheRead: ctx, cacheWrite: Math.floor(r() * 4000), output: 80 + Math.floor(r() * 1400), tools: r() < 0.7 ? [["Bash", "Edit", "Read", "Grep"][Math.floor(r() * 4)]] : null });
        }
        ts += 30_000 + Math.floor(r() * 200_000);
      }
    }
  }
  const data = acc.finish();
  data.sample = true;
  return data;
}
