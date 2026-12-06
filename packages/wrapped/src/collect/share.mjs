// Helpers several collectors share, on top of fsutil: where VS Code-family editors keep their per-user data on each
// platform (<appData>/<Product>/User and the remote-server folders), a workspace's project name from its
// workspace.json, a file's first bytes, the text inside the many shapes a chat message's content takes, and the
// "totals on the last reply" rule for tools that record tokens per session rather than per answer.
//
// Reads: only the files a caller names (workspace.json, the head of a file). Invariants: never throws; returns
// null / [] when something is missing or unreadable; keeps no message text.

import { openSync, readSync, closeSync } from "node:fs";
import { join } from "node:path";
import { appDataDirs, home, isDir, projectName, readJson, toMs } from "./fsutil.mjs";

/** The VS Code-family editors whose user folders the editor-extension collectors look in. */
export const VSCODE_PRODUCTS = ["Code", "Code - Insiders", "VSCodium", "VSCodium - Insiders", "Code - OSS", "Cursor", "Windsurf", "Windsurf - Next", "Kiro", "Trae", "Trae CN", "Positron", "Void", "Antigravity"];

/** Remote-server data folders (in the home folder) and the product each belongs to. */
const SERVERS = [
  [".vscode-server", "Code"],
  [".vscode-server-insiders", "Code - Insiders"],
  [".vscodium-server", "VSCodium"],
  [".cursor-server", "Cursor"],
  [".windsurf-server", "Windsurf"],
  [".kiro-server", "Kiro"],
];

/**
 * Existing "User" folders of the given products: [{ product, dir }] (dir = <appData>/<Product>/User, or
 * ~/.vscode-server/data/User and friends on a remote host).
 */
export function vscodeUserDirs(products = VSCODE_PRODUCTS) {
  const out = [];
  const seen = new Set();
  const add = (product, dir) => {
    if (!seen.has(dir) && isDir(dir)) {
      seen.add(dir);
      out.push({ product, dir });
    }
  };
  for (const base of appDataDirs()) for (const p of products) add(p, join(base, p, "User"));
  for (const [folder, p] of SERVERS) if (products.includes(p)) add(p, join(home(), folder, "data", "User"));
  return out;
}

/** A local path from a file:// (or vscode-remote://) URI, or the input when it is a plain path. */
export function uriToPath(uri) {
  if (typeof uri !== "string" || !uri) return null;
  let s = uri;
  const m = s.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/.*)$/i);
  if (m) s = m[1];
  try {
    s = decodeURIComponent(s);
  } catch {
    /* keep as is */
  }
  return s;
}

const wsCache = new Map();

/** The project (folder name) a workspaceStorage/<hash> folder belongs to, from its workspace.json; null if none. */
export async function workspaceProject(wsDir) {
  if (wsCache.has(wsDir)) return wsCache.get(wsDir);
  const j = await readJson(join(wsDir, "workspace.json"), 1 << 20);
  const name = projectName(uriToPath(j?.folder ?? j?.workspace ?? null)?.replace(/\.code-workspace$/, ""));
  wsCache.set(wsDir, name);
  return name;
}

/** The first `n` bytes of a file as text ("" when unreadable). */
export function readHead(path, n = 1 << 20) {
  let fd;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(n);
    const got = readSync(fd, buf, 0, n, 0);
    return buf.toString("utf8", 0, got);
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* closed */
      }
    }
  }
}

/**
 * The plain text of a message's content: a string, or an array of blocks ({ type: "text", text }, { text },
 * { type: "input_text" }, { Text: "..." }, { text: { value } }); tool calls, tool results, images and thinking are
 * left out.
 */
export function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) {
    if (content && typeof content === "object") {
      if (typeof content.text === "string") return content.text;
      if (typeof content.value === "string") return content.value;
      if (Array.isArray(content.parts)) return textOf(content.parts);
    }
    return "";
  }
  const out = [];
  for (const b of content) {
    if (typeof b === "string") out.push(b);
    else if (!b || typeof b !== "object") continue;
    else if (b.type && !/^(?:text|input_text|output_text)$/.test(b.type)) continue;
    else if (typeof b.text === "string") out.push(b.text);
    else if (typeof b.text?.value === "string") out.push(b.text.value);
    else if (typeof b.Text === "string") out.push(b.Text);
    else if (typeof b.value === "string" && !b.type) out.push(b.value);
  }
  return out.join("\n");
}

/** Whether any token count in a { input, output, reasoning, cacheRead, cacheWrite } is above zero. */
export function hasTokens(t) {
  return !!t && ["input", "output", "reasoning", "cacheRead", "cacheWrite"].some((k) => Number(t[k]) > 0);
}

/**
 * For tools that record tokens per session, not per answer: every reply is counted, and the session's recorded
 * totals go on its last reply (so the year's token sum is exact and nothing is spread by guesswork). With totals but
 * no replies, one reply at `fallback.ts` carries them. `replies`: [{ ts, model, id, ... }] (provider, session,
 * project in `base`).
 */
export function emitWithTotals(acc, base, replies, totals, fallback = null) {
  const list = replies.filter((r) => Number.isFinite(r.ts));
  if (!list.length) {
    if (hasTokens(totals) && fallback && Number.isFinite(fallback.ts)) acc.reply({ ...base, ...fallback, ...totals });
    return;
  }
  list.forEach((r, i) => acc.reply({ ...base, ...r, ...(i === list.length - 1 && hasTokens(totals) ? totals : {}) }));
}

/** A number, or 0 for anything that is not a finite non-negative number. */
export function n0(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** A time from SQLite: "YYYY-MM-DD HH:MM:SS" (CURRENT_TIMESTAMP, which is UTC), ISO strings, seconds or ms. */
export function sqlTime(v) {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(v)) return Date.parse(`${v.replace(" ", "T")}Z`);
  return toMs(v);
}
