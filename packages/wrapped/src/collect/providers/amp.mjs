// Sourcegraph Amp: threads kept on this machine as <data>/amp/threads/T-<id>.json (Linux and macOS
// ~/.local/share/amp/threads, also ~/Library/Application Support/amp/threads and %LOCALAPPDATA%\amp\threads). Newer
// Amp versions keep threads on ampcode.com and may leave few or none here. A thread: { id, created (ms), env.initial
// .trees[{ displayName, uri }], messages[{ role, messageId, content[{ type: "text", text } | { type: "tool_use", name }
// | { type: "tool_result" } | { type: "thinking" }], meta { sentAt }, state { type, stopReason }, usage { model,
// inputTokens, outputTokens, cacheCreationInputTokens, cacheReadInputTokens, timestamp } }], usageLedger { events[{
// timestamp, model, tokens { input, output, cacheReadInputTokens, cacheCreationInputTokens } }] } }.
// User messages with text blocks are prompts (tool results are not); each assistant message is a reply with its
// recorded usage; when no message carries usage, the ledger's events are the replies; with neither, output tokens are
// estimated from text length. Amp's "credits" are not dollars, so no cost is taken.
// Invariants: threads untouched since the year began are skipped; ids are <thread>:<messageId>.

import { basename, join } from "node:path";
import { dataDirs, estimateTokens, home, isDir, ls, projectName, readJson, statSafe, sumBytes, toMs } from "../fsutil.mjs";
import { n0, uriToPath } from "../share.mjs";

export const provider = "amp";

function roots() {
  const out = new Set();
  for (const d of dataDirs()) out.add(join(d, "amp", "threads"));
  out.add(join(home(), ".local", "share", "amp", "threads"));
  return [...out].filter(isDir);
}

export async function discover() {
  const out = [];
  for (const root of roots()) {
    const files = [];
    for (const n of ls(root)) {
      if (!n.endsWith(".json")) continue;
      const p = join(root, n);
      const s = statSafe(p);
      if (s?.isFile()) files.push({ path: p, size: s.size, mtime: s.mtimeMs });
    }
    if (files.length) out.push({ provider, label: "Amp threads", path: root, files, bytes: sumBytes(files) });
  }
  return out;
}

export async function read(source, acc, ctx = {}) {
  let estimated = false;
  for (const f of source.files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < (ctx.since ?? 0)) continue;
    const t = await readJson(f.path, 256 << 20);
    ctx.onBytes?.(f.size);
    ctx.onFile?.(f);
    if (t && typeof t === "object" && !Array.isArray(t) && thread(t, f, acc)) estimated = true;
  }
  if (estimated) acc.note(provider, "tokens (some threads)", "Some Amp threads keep no token counts: their output tokens are estimated from text length.");
}

function thread(t, f, acc) {
  const session = t.id ?? basename(f.path, ".json");
  const created = toMs(t.created);
  const tree = t.env?.initial?.trees?.[0];
  const project = projectName(uriToPath(tree?.uri)) ?? projectName(tree?.displayName);
  const msgs = Array.isArray(t.messages) ? t.messages : [];
  const hasUsage = msgs.some((m) => m?.role === "assistant" && m.usage && typeof m.usage === "object");
  const ledger = Array.isArray(t.usageLedger?.events) ? t.usageLedger.events : [];
  let last = Number.isFinite(created) ? created : f.mtime;
  let est = false;
  msgs.forEach((m, i) => {
    if (!m || typeof m !== "object") return;
    const id = `${session}:${m.messageId ?? i}`;
    const blocks = Array.isArray(m.content) ? m.content : typeof m.content === "string" ? [{ type: "text", text: m.content }] : [];
    if (m.role === "user") {
      const ts = toMs(m.meta?.sentAt);
      if (Number.isFinite(ts)) last = ts;
      const text = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
      if (text) acc.prompt({ provider, session, ts: last, text, project, id });
      return;
    }
    if (m.role !== "assistant") return;
    const u = m.usage && typeof m.usage === "object" ? m.usage : null;
    const t2 = toMs(u?.timestamp);
    const ts = Number.isFinite(t2) ? t2 : last;
    const tools = blocks.filter((b) => b?.type === "tool_use" && b.name).map((b) => b.name);
    if (m.state?.stopReason === "cancelled" || m.state?.type === "cancelled") acc.error({ provider, session, ts, kind: "interrupt" });
    if (u) {
      acc.reply({ provider, session, ts, model: u.model ?? null, input: n0(u.inputTokens), output: n0(u.outputTokens), cacheRead: n0(u.cacheReadInputTokens), cacheWrite: n0(u.cacheCreationInputTokens), id, project, tools: tools.length ? tools : null });
    } else if (hasUsage || ledger.length) {
      tools.forEach((n, k) => acc.once(`${provider}:tool:${id}:${k}`) && acc.tool({ provider, session, ts, name: n }));
    } else {
      const text = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
      est = est || !!text;
      acc.reply({ provider, session, ts, model: null, output: estimateTokens(text), estimated: !!text, id, project, tools: tools.length ? tools : null });
    }
  });
  if (!hasUsage) {
    ledger.forEach((ev, i) => {
      if (!ev || typeof ev !== "object") return;
      const tk = ev.tokens ?? {};
      const ts = toMs(ev.timestamp);
      acc.reply({ provider, session, ts: Number.isFinite(ts) ? ts : last, model: ev.model ?? null, input: n0(tk.input), output: n0(tk.output), cacheRead: n0(tk.cacheReadInputTokens), cacheWrite: n0(tk.cacheCreationInputTokens), id: `${session}:ledger:${i}`, project });
    });
  }
  return est;
}
