// Google Antigravity: ~/.gemini/antigravity. What is read:
// - conversations/<id>.pb: one conversation each, encrypted protobuf, never decoded: its birth time and last change
//   are two moments of use of session <id>.
// - brain/<id>/: the agent's artifacts for conversation <id> (task.md, implementation_plan.md, walkthrough.md, ...):
//   each file's last change, and updatedAt from its <name>.metadata.json ({ artifactType, summary, updatedAt };
//   the summary is never read further), are moments of use.
// - annotations/<id>.pbtxt: text protobuf; only last_user_view_time { seconds } is read.
// No prompts, replies, tokens or models are readable, and the note says so.
//
// Invariants: discover stats and lists only; read opens only small metadata and annotation files (1 MB cap).

import { join } from "node:path";
import { home, isDir, ls, readJson, readText, statSafe, sumBytes, toMs } from "../fsutil.mjs";
import { fileActivity, pbFiles } from "./windsurf.mjs";

export const provider = "antigravity";

const NOTE = "Antigravity stores conversations encrypted, so only conversations and the days they were used are counted: no prompts, tokens or models.";

export async function discover() {
  const root = join(home(), ".gemini", "antigravity");
  if (!isDir(root)) return [];
  const files = pbFiles(join(root, "conversations")).map((f) => ({ ...f, kind: "conversation" }));
  const brain = join(root, "brain");
  for (const id of ls(brain)) {
    const d = join(brain, id);
    for (const n of ls(d)) {
      const p = join(d, n);
      const s = statSafe(p);
      if (s?.isFile()) files.push({ path: p, size: s.size, mtime: s.mtimeMs, kind: "brain", session: id });
    }
  }
  for (const f of pbFiles(join(root, "annotations"), ".pbtxt")) files.push({ ...f, kind: "annotation" });
  if (!files.length) return [];
  return [{ provider, label: "Antigravity conversations", path: root, files, bytes: sumBytes(files), note: NOTE }];
}

export async function read(source, acc, ctx = {}) {
  for (const f of source.files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < (ctx.since ?? 0)) continue;
    const name = f.path.split(/[\\/]/).pop();
    if (f.kind === "conversation") fileActivity(acc, provider, name.replace(/\.pb$/, ""), f);
    else if (f.kind === "brain") {
      acc.activity({ provider, session: f.session, ts: f.mtime });
      if (name.endsWith(".metadata.json")) {
        const m = await readJson(f.path, 1 << 20);
        const t = toMs(m?.updatedAt);
        if (Number.isFinite(t)) acc.activity({ provider, session: f.session, ts: t });
      }
    } else if (f.kind === "annotation") {
      const t = await readText(f.path, 1 << 20);
      const m = t?.match(/last_user_view_time\s*:?\s*\{\s*seconds\s*:\s*(\d+)/);
      if (m) acc.activity({ provider, session: name.replace(/\.pbtxt$/, ""), ts: Number(m[1]) * 1000 });
    }
    ctx.onFile?.(f);
  }
  acc.note(provider, "history", NOTE);
}
