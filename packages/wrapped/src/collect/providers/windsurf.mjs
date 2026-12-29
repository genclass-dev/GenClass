// Windsurf (Codeium): ~/.codeium/windsurf/cascade/<conversationId>.pb (and windsurf-next, windsurf-insiders). Each
// file is one Cascade conversation, stored encrypted: nothing inside is read (no prompts, replies, tokens or models).
// What is recorded: one session per file, active when the file was created (birth time, where the file system keeps
// one) and when it last changed. The note says plainly that only sessions and dates are counted.
//
// Invariants: stat and readdir only, in discover and in read; never tries to decrypt.

import { join } from "node:path";
import { home, isDir, ls, statSafe, sumBytes } from "../fsutil.mjs";

export const provider = "windsurf";

const NOTE = "Windsurf encrypts its Cascade history, so only conversations and the days they were used are counted: no prompts, tokens or models.";

/** .pb files of a folder with size, mtime and birth time. */
export function pbFiles(dir, ext = ".pb") {
  const out = [];
  for (const n of ls(dir)) {
    if (!n.endsWith(ext)) continue;
    const p = join(dir, n);
    const s = statSafe(p);
    if (s?.isFile()) out.push({ path: p, size: s.size, mtime: s.mtimeMs, birth: s.birthtimeMs });
  }
  return out;
}

/** Records a file's creation and last change as two moments of one session. */
export function fileActivity(acc, prov, session, f) {
  const b = f.birth;
  if (b > 0 && b <= f.mtime && f.mtime - b > 1000) acc.activity({ provider: prov, session, ts: b });
  acc.activity({ provider: prov, session, ts: f.mtime });
}

export async function discover() {
  const out = [];
  for (const d of ["windsurf", "windsurf-next", "windsurf-insiders"]) {
    const dir = join(home(), ".codeium", d, "cascade");
    if (!isDir(dir)) continue;
    const files = pbFiles(dir);
    if (files.length) out.push({ provider, label: `Windsurf Cascade (${d})`, path: dir, files, bytes: sumBytes(files), note: NOTE });
  }
  return out;
}

export async function read(source, acc, ctx = {}) {
  for (const f of source.files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < (ctx.since ?? 0)) continue;
    fileActivity(acc, provider, f.path.split(/[\\/]/).pop().replace(/\.pb$/, ""), f);
    ctx.onFile?.(f);
  }
  acc.note(provider, "history", NOTE);
}
