// Continue (continue.dev, VS Code and JetBrains): ~/.continue ($CONTINUE_GLOBAL_DIR). What is read:
// - sessions/sessions.json: [{ sessionId, title, dateCreated (ms, as a number or a string), workspaceDirectory }].
// - sessions/<sessionId>.json: { sessionId, workspaceDirectory, history: [{ message: { role: "user" | "assistant" |
//   "thinking" | "tool", content: string | [{ type: "text", text }], toolCalls[{ function { name } }] },
//   promptLogs[{ completionOptions.model, modelTitle }] }] }. User messages are what the person typed (context items
//   are kept apart by Continue); assistant tool calls are tool calls. Messages have no times of their own: they are
//   dated at the session's creation (dateCreated, else the file's last change), one second apart, and the note says so.
// - dev_data/<version>/tokensGenerated.jsonl: one line per model call { model, provider, promptTokens,
//   generatedTokens, timestamp }: the replies, with recorded tokens and real times. When it exists, replies come only
//   from it (so nothing counts twice); without it, assistant messages are replies with tokens estimated from length.
// Invariants: files untouched since the year began are skipped; ids are <session>:<index> and <file>:<line>.

import { basename, join } from "node:path";
import { estimateTokens, forEachLine, home, isDir, ls, parseLine, projectName, readJson, statSafe, sumBytes, toMs } from "../fsutil.mjs";
import { n0, textOf, uriToPath } from "../share.mjs";

export const provider = "continue";

function root() {
  return process.env.CONTINUE_GLOBAL_DIR || join(home(), ".continue");
}

export async function discover() {
  const r = root();
  if (!isDir(r)) return [];
  const files = [];
  const sdir = join(r, "sessions");
  for (const n of ls(sdir)) {
    if (!n.endsWith(".json") || n === "sessions.json") continue;
    const p = join(sdir, n);
    const s = statSafe(p);
    if (s?.isFile()) files.push({ path: p, size: s.size, mtime: s.mtimeMs, kind: "session" });
  }
  const dev = join(r, "dev_data");
  for (const v of ls(dev)) {
    const p = join(dev, v, "tokensGenerated.jsonl");
    const s = statSafe(p);
    if (s?.isFile()) files.push({ path: p, size: s.size, mtime: s.mtimeMs, kind: "tokens" });
  }
  if (!files.length) return [];
  return [{ provider, label: "Continue sessions", path: r, files, bytes: sumBytes(files), index: join(sdir, "sessions.json") }];
}

export async function read(source, acc, ctx = {}) {
  const since = ctx.since ?? 0;
  const tokenFiles = source.files.filter((f) => f.kind === "tokens");
  let tokenRecords = 0;
  for (const f of tokenFiles) {
    if (f.mtime < since) continue;
    let line = 0;
    await forEachLine(f.path, (buf, s, e) => {
      line++;
      const o = parseLine(buf, s, e);
      if (!o || typeof o !== "object") return;
      const ts = toMs(o.timestamp);
      tokenRecords++;
      acc.reply({ provider, session: "tokens-log", ts, model: o.model ?? null, input: n0(o.promptTokens), output: n0(o.generatedTokens), id: `${f.path}:${line}` });
    }, { onBytes: ctx.onBytes });
    ctx.onFile?.(f);
  }
  const fromLog = tokenRecords > 0;
  const index = new Map();
  const idx = await readJson(source.index, 128 << 20);
  if (Array.isArray(idx)) for (const s of idx) if (s?.sessionId) index.set(s.sessionId, s);
  let estimated = false;
  let undated = false;
  for (const f of source.files) {
    if (f.kind !== "session") continue;
    if (ctx.signal?.aborted) return;
    if (f.mtime < since) continue;
    const doc = await readJson(f.path, 256 << 20);
    ctx.onBytes?.(f.size);
    ctx.onFile?.(f);
    if (!doc || !Array.isArray(doc.history)) continue;
    const session = doc.sessionId ?? basename(f.path, ".json");
    const meta = index.get(session) ?? {};
    const project = projectName(uriToPath(doc.workspaceDirectory ?? meta.workspaceDirectory ?? null));
    let t0 = toMs(meta.dateCreated ?? doc.dateCreated);
    if (!Number.isFinite(t0)) t0 = f.mtime;
    undated = true;
    doc.history.forEach((item, i) => {
      const m = item?.message;
      if (!m || typeof m !== "object") return;
      const ts = t0 + i * 1000;
      const id = `${session}:${i}`;
      if (m.role === "user") {
        const text = textOf(m.content);
        if (text) acc.prompt({ provider, session, ts, text, project, id });
      } else if (m.role === "assistant") {
        const tools = (Array.isArray(m.toolCalls) ? m.toolCalls : []).map((c) => c?.function?.name).filter(Boolean);
        if (fromLog) {
          tools.forEach((t, j) => acc.once(`${provider}:tool:${id}:${j}`) && acc.tool({ provider, session, ts, name: t }));
          return;
        }
        const text = textOf(m.content);
        const log = Array.isArray(item.promptLogs) ? item.promptLogs[0] : null;
        estimated = estimated || !!text;
        acc.reply({ provider, session, ts, model: log?.completionOptions?.model ?? log?.modelTitle ?? null, output: estimateTokens(text), estimated: !!text, id, project, tools: tools.length ? tools : null });
      }
    });
  }
  if (undated) acc.note(provider, "times", "Continue keeps one time per session (its creation): its messages are dated then.");
  if (estimated) acc.note(provider, "tokens", "Continue's usage log (dev_data tokensGenerated.jsonl) was not found: tokens are estimated from message length (about 4 characters a token).");
}
