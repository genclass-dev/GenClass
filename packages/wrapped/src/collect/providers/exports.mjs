// ChatGPT and Claude.ai data exports on this machine: zips (and unzipped folders) at the top level of ~/Downloads,
// ~/Desktop and ~/Documents, and any file or folder the person names with `--import` (importPath). What is read:
// - discover: zip names that look like an export (ChatGPT: <hex hash>-YYYY-MM-DD-HH-MM-SS....zip; Claude:
//   data-....zip; or a name with chatgpt / openai / claude / anthropic in it), then only the zip's last 128 KB and its
//   central directory, to confirm it holds conversations.json beside the export's own files (ChatGPT: chat.html,
//   user.json, message_feedback.json...; Claude: users.json, projects.json); folders holding conversations.json and
//   those files. No message is read in discover.
// - read: only the conversations file(s), decompressed from the zip one entry at a time (core/zip.mjs, zlib's raw
//   inflate), parsed by core/exports.mjs (at most 480 MB each, the limit of a JavaScript string).
// Two collectors share this file, one per provider id ("chatgpt", "claude-ai"); each discovers its own kind.
// Invariants: read-only; an export last changed before the year began is skipped unless the person imported it.

import { open } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import { basename, join } from "node:path";
import { home, isDir, isFile, ls, readJson, statSafe } from "../fsutil.mjs";
import { readHead } from "../share.mjs";
import { findCentralDirectory, parseCentralDirectory, readZipEntry } from "../../core/zip.mjs";
import { detectExport, isConversationsFile, MAX_CONVERSATIONS_BYTES, readExportJson } from "../../core/exports.mjs";

const KIND_PROVIDER = { chatgpt: "chatgpt", claude: "claude-ai" };
const LABEL = { chatgpt: "ChatGPT export", claude: "Claude export" };

const ZIP_NAME = /^(?:[0-9a-f]{20,}-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}.*|data-.+|.*(?:chatgpt|openai|claude|anthropic).*)\.zip$/i;

/** A zip's file entries, reading only its tail and central directory; null when it is not a readable zip. */
export async function zipEntries(path) {
  let fh;
  try {
    fh = await open(path, "r");
    const { size } = await fh.stat();
    const n = Math.min(size, 128 * 1024);
    const tail = Buffer.alloc(n);
    await fh.read(tail, 0, n, size - n);
    const cd = findCentralDirectory(tail, size - n);
    if (!cd || !(cd.size > 0) || cd.size > 256 << 20 || cd.offset + cd.size > size) return null;
    const buf = Buffer.alloc(cd.size);
    await fh.read(buf, 0, cd.size, cd.offset);
    return parseCentralDirectory(buf);
  } catch {
    return null;
  } finally {
    await fh?.close().catch(() => {});
  }
}

/** One entry's uncompressed bytes, reading only its local header and data from the file. */
async function zipEntryBytes(path, entry) {
  const fh = await open(path, "r");
  try {
    const head = Buffer.alloc(30);
    await fh.read(head, 0, 30, entry.offset);
    const len = 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
    const buf = Buffer.alloc(len + entry.compressedSize);
    await fh.read(buf, 0, buf.length, entry.offset);
    return await readZipEntry(buf, { ...entry, offset: 0 }, (u8) => inflateRawSync(u8));
  } finally {
    await fh.close().catch(() => {});
  }
}

/** Which export a lone conversations.json is, from its first bytes. */
function sniffJson(path) {
  const head = readHead(path, 256 * 1024);
  if (/"mapping"\s*:/.test(head)) return "chatgpt";
  if (/"chat_messages"\s*:/.test(head)) return "claude";
  return null;
}

/** A Source for an export (zip, folder or conversations file) of a known kind. */
function sourceFor(path, kind, form, extra = {}) {
  const s = statSafe(path);
  const files = form === "dir" ? extra.parts.map((p) => ({ path: p, size: statSafe(p)?.size ?? 0, mtime: statSafe(p)?.mtimeMs ?? 0 })) : [{ path, size: s?.size ?? 0, mtime: s?.mtimeMs ?? 0 }];
  return { provider: KIND_PROVIDER[kind], label: LABEL[kind], path, files, bytes: files.reduce((a, f) => a + f.size, 0), kind, form, ...extra };
}

async function scan(want) {
  const out = [];
  for (const d of ["Downloads", "Desktop", "Documents"]) {
    const dir = join(home(), d);
    if (!isDir(dir)) continue;
    for (const n of ls(dir)) {
      const p = join(dir, n);
      if (ZIP_NAME.test(n) && isFile(p)) {
        const entries = await zipEntries(p);
        if (!entries) continue;
        const kind = detectExport(entries.map((e) => e.name));
        if (kind === want) out.push(sourceFor(p, kind, "zip", { entries: entries.filter((e) => isConversationsFile(e.name)) }));
      } else if (!n.startsWith(".") && isFile(join(p, "conversations.json"))) {
        const names = ls(p);
        const kind = detectExport(names);
        if (kind === want) out.push(sourceFor(p, kind, "dir", { parts: names.filter(isConversationsFile).map((x) => join(p, x)) }));
      }
    }
  }
  return out;
}

/**
 * A Source for a file or folder the person pointed at (`--import`): an export zip, an unzipped export folder, or a
 * conversations.json. Null when it is none of these.
 */
export async function importPath(path) {
  const s = statSafe(path);
  if (!s) return null;
  if (s.isDirectory()) {
    const names = ls(path);
    const parts = names.filter(isConversationsFile).map((x) => join(path, x));
    if (!parts.length) return null;
    const kind = detectExport(names) ?? sniffJson(parts[0]);
    return kind ? { ...sourceFor(path, kind, "dir", { parts }), imported: true } : null;
  }
  if (/\.zip$/i.test(path)) {
    const entries = await zipEntries(path);
    if (!entries) return null;
    const conv = entries.filter((e) => isConversationsFile(e.name));
    if (!conv.length) return null;
    let kind = detectExport(entries.map((e) => e.name));
    if (!kind) {
      try {
        const head = (await zipEntryBytes(path, conv[0])).subarray(0, 256 * 1024).toString("utf8");
        kind = /"mapping"\s*:/.test(head) ? "chatgpt" : /"chat_messages"\s*:/.test(head) ? "claude" : null;
      } catch {
        kind = null;
      }
    }
    return kind ? { ...sourceFor(path, kind, "zip", { entries: conv }), imported: true } : null;
  }
  if (/\.json$/i.test(path)) {
    const kind = sniffJson(path);
    return kind ? { ...sourceFor(path, kind, "json"), imported: true } : null;
  }
  return null;
}

async function read(source, acc, ctx = {}) {
  const f = source.files[0];
  if (!source.imported && f && f.mtime < (ctx.since ?? 0) && source.form !== "dir") return;
  let read = 0;
  let tooBig = 0;
  if (source.form === "zip") {
    for (const e of source.entries ?? []) {
      if (ctx.signal?.aborted) return;
      if (e.size > MAX_CONVERSATIONS_BYTES) {
        tooBig++;
        continue;
      }
      let json;
      try {
        json = JSON.parse((await zipEntryBytes(source.path, e)).toString("utf8"));
      } catch {
        continue;
      }
      read += readExportJson(json, acc, source.kind).conversations;
      ctx.onBytes?.(e.compressedSize);
    }
  } else {
    for (const p of source.files) {
      if (ctx.signal?.aborted) return;
      if (!source.imported && p.mtime < (ctx.since ?? 0)) continue;
      if (p.size > MAX_CONVERSATIONS_BYTES) {
        tooBig++;
        continue;
      }
      const json = await readJson(p.path, MAX_CONVERSATIONS_BYTES);
      if (json) read += readExportJson(json, acc, source.kind).conversations;
      ctx.onBytes?.(p.size);
      ctx.onFile?.(p);
    }
  }
  if (tooBig) acc.note(KIND_PROVIDER[source.kind], "large export", `${basename(source.path)} has a conversations file over 480 MB, which cannot be read in one piece: it was left out.`);
  return read;
}

/** ChatGPT exports. */
export const chatgptExports = { provider: "chatgpt", discover: () => scan("chatgpt"), read };

/** Claude.ai exports. */
export const claudeExports = { provider: "claude-ai", discover: () => scan("claude"), read };
