// Jan (janhq): threads in <data>/threads/<threadId>/ with thread.json { id, title, created, assistants[{ model { id }
// }] } and messages.jsonl, one message per line { id, thread_id, role, content[{ type: "text", text { value } }] or a
// string, created_at / created (ms or seconds), completed_at, metadata { model?, usage? { prompt_tokens,
// completion_tokens }, tokenSpeed? { tokenCount } } }. The data folder is <appData>/Jan/data (Tauri versions; also
// %APPDATA%, $XDG_DATA_HOME), or ~/jan in the older Electron versions. User messages are prompts; assistant messages
// are replies with recorded usage when present (usage, else tokenSpeed's streamed token count as output), otherwise
// output estimated from text length.
// Invariants: threads untouched since the year began are skipped; ids are <thread>:<message id>.

import { basename, dirname, join } from "node:path";
import { appDataDirs, dataDirs, estimateTokens, forEachLine, home, isDir, ls, parseLine, readJson, statSafe, sumBytes, toMs } from "../fsutil.mjs";
import { n0, textOf } from "../share.mjs";

export const provider = "jan";

function roots() {
  const out = new Set();
  for (const d of [...appDataDirs(), ...dataDirs()]) for (const n of ["Jan", "jan", "jan.ai.app", "Jan-nightly"]) out.add(join(d, n, "data", "threads"));
  out.add(join(home(), "jan", "threads"));
  return [...out].filter(isDir);
}

export async function discover() {
  const out = [];
  for (const root of roots()) {
    const files = [];
    for (const id of ls(root)) {
      const p = join(root, id, "messages.jsonl");
      const s = statSafe(p);
      if (s?.isFile()) files.push({ path: p, size: s.size, mtime: s.mtimeMs });
    }
    if (files.length) out.push({ provider, label: "Jan threads", path: root, files, bytes: sumBytes(files) });
  }
  return out;
}

export async function read(source, acc, ctx = {}) {
  let estimated = false;
  for (const f of source.files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < (ctx.since ?? 0)) continue;
    const t = (await readJson(join(dirname(f.path), "thread.json"), 16 << 20)) ?? {};
    const session = t.id ?? basename(dirname(f.path));
    const model = t.assistants?.[0]?.model?.id ?? t.model?.id ?? null;
    let n = 0;
    await forEachLine(f.path, (buf, s, e) => {
      const m = parseLine(buf, s, e);
      if (!m || typeof m !== "object") return;
      n++;
      const ts = toMs(m.created_at ?? m.created ?? m.createdAt);
      const id = `${session}:${m.id ?? n}`;
      const text = textOf(m.content);
      if (m.role === "user") {
        if (text) acc.prompt({ provider, session, ts, text, id });
        return;
      }
      if (m.role !== "assistant") return;
      const md = m.metadata ?? {};
      const u = md.usage ?? {};
      const input = n0(u.prompt_tokens ?? u.input_tokens);
      const output = n0(u.completion_tokens ?? u.output_tokens) || n0(md.tokenSpeed?.tokenCount ?? md.token_speed?.tokenCount);
      const mdl = md.model?.id ?? (typeof md.model === "string" ? md.model : null) ?? model;
      if (input + output > 0) acc.reply({ provider, session, ts, model: mdl, input, output, id });
      else {
        estimated = estimated || !!text;
        acc.reply({ provider, session, ts, model: mdl, output: estimateTokens(text), estimated: !!text, id });
      }
    }, { onBytes: ctx.onBytes });
    ctx.onFile?.(f);
  }
  if (estimated) acc.note(provider, "tokens (some replies)", "Some Jan replies keep no token counts: their output tokens are estimated from text length.");
}
