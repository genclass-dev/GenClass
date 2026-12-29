// File helpers every collector shares: a fast line reader that hands out raw byte ranges (so a collector can skip a
// huge line without decoding it), transparent .zst/.gz decompression, read-only SQLite (node:sqlite, else the sqlite3
// program, else a copy), and a bounded directory walk.
//
// Invariants:
// - Read only. Nothing here writes outside the system temp folder, and a temp copy is removed right after use.
// - Never throws into a collector for a missing or unreadable file: helpers return null / [] and the collector says
//   why in its source status.
// - Memory stays flat on any file size: lines are streamed; a line longer than MAX_LINE is skipped (counted).

import { createReadStream, promises as fsp, existsSync, statSync, readdirSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { homedir, tmpdir, platform } from "node:os";
import { join, basename } from "node:path";
import * as zlib from "node:zlib";

const NL = 10;
/** Lines longer than this (64 MB) are skipped rather than buffered. */
const MAX_LINE = 64 * 1024 * 1024;

/** The home folder (HOME wins, for tests). */
export function home() {
  return process.env.HOME || homedir();
}

/** Platform-specific application-data folders, most likely first. */
export function appDataDirs() {
  const h = home();
  const p = platform();
  if (p === "darwin") return [join(h, "Library", "Application Support")];
  if (p === "win32") return [process.env.APPDATA, process.env.LOCALAPPDATA].filter(Boolean);
  return [process.env.XDG_CONFIG_HOME || join(h, ".config")];
}

/** Platform-specific data folders (~/.local/share and friends). */
export function dataDirs() {
  const h = home();
  const p = platform();
  if (p === "win32") return [process.env.LOCALAPPDATA, process.env.APPDATA].filter(Boolean);
  return [process.env.XDG_DATA_HOME || join(h, ".local", "share"), ...(p === "darwin" ? [join(h, "Library", "Application Support")] : [])];
}

/** stat that returns null instead of throwing. */
export function statSafe(p) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

export function isDir(p) {
  return !!statSafe(p)?.isDirectory();
}

export function isFile(p) {
  return !!statSafe(p)?.isFile();
}

/** Directory entries (names), [] when unreadable. */
export function ls(p) {
  try {
    return readdirSync(p);
  } catch {
    return [];
  }
}

/**
 * Files under `root` whose name passes `match`, depth-first, at most `maxDepth` levels and `limit` files, skipping
 * `skip` folder names and anything after `deadline` (ms timestamp). Returns [{ path, size, mtime }].
 */
export function walk(root, { match = () => true, maxDepth = 8, limit = 200_000, skip = DEFAULT_SKIP, deadline = Infinity, follow = false } = {}) {
  const out = [];
  const stack = [[root, 0]];
  while (stack.length && out.length < limit) {
    if (Date.now() > deadline) break;
    const [dir, depth] = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.isDirectory() || (follow && e.isSymbolicLink() && isDir(p))) {
        if (depth < maxDepth && !skip.has(e.name)) stack.push([p, depth + 1]);
      } else if ((e.isFile() || e.isSymbolicLink()) && match(e.name, p)) {
        const st = statSafe(p);
        if (st?.isFile()) out.push({ path: p, size: st.size, mtime: st.mtimeMs });
        if (out.length >= limit) break;
      }
    }
  }
  return out;
}

/** Folders a walk for project files never goes into. */
export const DEFAULT_SKIP = new Set(["node_modules", ".git", ".hg", ".svn", "Library", ".Trash", "venv", ".venv", "__pycache__", ".cache", "dist", "build", ".next", ".nuxt", "target", "Pods", ".gradle", ".npm", ".pnpm-store", ".yarn", "DerivedData", "vendor", ".terraform", ".cargo", ".rustup", "go", ".docker", "Applications", "Movies", "Music", "Pictures", "Photos Library.photoslibrary"]);

/** A readable stream of a file's bytes, decompressed when it ends in .zst or .gz. Null when it cannot be opened. */
export function openBytes(path) {
  try {
    const raw = createReadStream(path, { highWaterMark: 1 << 20 });
    if (path.endsWith(".gz")) return Object.assign(raw.pipe(zlib.createGunzip()), { source: raw });
    if (path.endsWith(".zst")) {
      if (typeof zlib.createZstdDecompress === "function") return Object.assign(raw.pipe(zlib.createZstdDecompress()), { source: raw });
      raw.destroy();
      const z = zstdBinary();
      if (!z) return null;
      const child = spawn(z, ["-dc", path], { stdio: ["ignore", "pipe", "ignore"] });
      return child.stdout;
    }
    return raw;
  } catch {
    return null;
  }
}

/** Whether .zst files can be read on this machine (Node 22.15+ has zstd; else the zstd program). */
export function canReadZstd() {
  return typeof zlib.createZstdDecompress === "function" || !!zstdBinary();
}

let zstdPath;
function zstdBinary() {
  if (zstdPath !== undefined) return zstdPath;
  zstdPath = null;
  for (const p of ["/opt/homebrew/bin/zstd", "/usr/local/bin/zstd", "/usr/bin/zstd"]) if (existsSync(p)) return (zstdPath = p);
  return zstdPath;
}

/**
 * Calls `onLine(buf, start, end)` for every line of a file (end exclusive, no newline), with raw bytes, so the caller
 * decides whether a line is worth decoding. `onBytes(n)` reports progress in compressed-or-raw bytes read.
 * Resolves to { lines, skipped } (skipped: lines over MAX_LINE). Never rejects: an unreadable file resolves with
 * error set.
 */
export function forEachLine(path, onLine, { onBytes } = {}) {
  return new Promise((resolve) => {
    const stream = openBytes(path);
    if (!stream) return resolve({ lines: 0, skipped: 0, error: "unreadable" });
    // the start of a line that runs past a chunk: its pieces are kept as they came and joined once, at its newline
    // (joining on every chunk copied a 50 MB tool output a thousand times over)
    let parts = [];
    let partLen = 0;
    let lines = 0;
    let skipped = 0;
    let dropping = false;
    // a decompressor's window lives in native memory the JS heap cannot see: freed here, file by file
    const done = () => {
      parts = [];
      try {
        stream.destroy();
        stream.source?.destroy();
      } catch {
        /* already closed */
      }
    };
    const emit = (buf, start, end) => {
      lines++;
      try {
        onLine(buf, start, end);
      } catch {
        /* a collector's bad line is its own problem */
      }
    };
    stream.on("data", (chunk) => {
      onBytes?.(chunk.length);
      let start = 0;
      if (partLen || dropping) {
        const nl = chunk.indexOf(NL);
        if (nl < 0) {
          if (dropping || partLen + chunk.length > MAX_LINE) {
            dropping = true;
            parts = [];
            partLen = 0;
          } else {
            parts.push(chunk);
            partLen += chunk.length;
          }
          return;
        }
        if (dropping) skipped++;
        else if (partLen + nl > MAX_LINE) skipped++;
        else {
          const line = Buffer.concat([...parts, chunk.subarray(0, nl)], partLen + nl);
          emit(line, 0, line.length);
        }
        dropping = false;
        parts = [];
        partLen = 0;
        start = nl + 1;
      }
      for (;;) {
        const nl = chunk.indexOf(NL, start);
        if (nl < 0) break;
        if (nl > start) emit(chunk, start, nl);
        start = nl + 1;
      }
      if (start < chunk.length) {
        // a copy, so the rest of the chunk is not kept alive by the piece
        parts = [Buffer.from(chunk.subarray(start))];
        partLen = parts[0].length;
      }
    });
    stream.on("end", () => {
      if (partLen && !dropping) {
        const line = Buffer.concat(parts, partLen);
        emit(line, 0, line.length);
      }
      done();
      resolve({ lines, skipped });
    });
    stream.on("error", () => {
      done();
      resolve({ lines, skipped, error: "read error" });
    });
  });
}

/** Parses a JSON line (a byte range or a string), or null. */
export function parseLine(buf, start, end) {
  try {
    return JSON.parse(typeof buf === "string" ? buf : buf.toString("utf8", start, end));
  } catch {
    return null;
  }
}

/** Reads and parses a whole JSON file (at most `max` bytes), or null. */
export async function readJson(path, max = 512 * 1024 * 1024) {
  try {
    const st = await fsp.stat(path);
    if (st.size > max) return null;
    return JSON.parse(await fsp.readFile(path, "utf8"));
  } catch {
    return null;
  }
}

/** Reads a text file (at most `max` bytes), or null. */
export async function readText(path, max = 256 * 1024 * 1024) {
  try {
    const st = await fsp.stat(path);
    if (st.size > max) return null;
    return await fsp.readFile(path, "utf8");
  } catch {
    return null;
  }
}

let nodeSqlite;
async function loadNodeSqlite() {
  if (nodeSqlite !== undefined) return nodeSqlite;
  nodeSqlite = null;
  const warn = process.emitWarning;
  try {
    // node:sqlite prints an "experimental" warning on import in Node 22; it is not the person's concern
    process.emitWarning = (w, ...rest) => (String(w?.message ?? w).includes("SQLite") ? undefined : warn.call(process, w, ...rest));
    nodeSqlite = (await import("node:sqlite")).DatabaseSync ?? null;
  } catch {
    nodeSqlite = null;
  } finally {
    process.emitWarning = warn;
  }
  return nodeSqlite;
}

/**
 * Opens a SQLite file read-only. Returns { all(sql, ...params) -> rows, close() } or null. Order of attempts:
 * node:sqlite on the file; node:sqlite on a temp copy (a database another app holds open in WAL mode); the sqlite3
 * program's JSON output.
 */
export async function openSqlite(path) {
  if (!isFile(path)) return null;
  const Db = await loadNodeSqlite();
  if (Db) {
    try {
      const db = new Db(path, { readOnly: true });
      db.prepare("select 1").get();
      return wrapNode(db, null);
    } catch {
      /* try a copy */
    }
    try {
      const dir = mkdtempSync(join(tmpdir(), "gc-wrapped-"));
      const copy = join(dir, basename(path));
      copyFileSync(path, copy);
      for (const ext of ["-wal", "-shm"]) if (existsSync(path + ext)) copyFileSync(path + ext, copy + ext);
      const db = new Db(copy, { readOnly: false });
      return wrapNode(db, dir);
    } catch {
      /* try the program */
    }
  }
  try {
    execFileSync("sqlite3", ["-version"], { stdio: "ignore" });
  } catch {
    return null;
  }
  return {
    all(sql, ...params) {
      if (params.length) sql = sql.replace(/\?/g, () => sqlLit(params.shift()));
      try {
        const out = execFileSync("sqlite3", ["-readonly", "-json", path, sql], { maxBuffer: 1 << 30, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
        return out.trim() ? JSON.parse(out) : [];
      } catch {
        return [];
      }
    },
    *iterate(sql, ...params) {
      yield* this.all(sql, ...params);
    },
    close() {},
  };
}

function wrapNode(db, tempDir) {
  return {
    all(sql, ...params) {
      try {
        return db.prepare(sql).all(...params);
      } catch {
        return [];
      }
    },
    *iterate(sql, ...params) {
      let it;
      try {
        const st = db.prepare(sql);
        it = typeof st.iterate === "function" ? st.iterate(...params) : st.all(...params);
      } catch {
        return;
      }
      yield* it;
    },
    close() {
      try {
        db.close();
      } catch {
        /* already closed */
      }
      if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    },
  };
}

function sqlLit(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}

/** A timestamp in ms from an ISO string, seconds, or ms. NaN when it is none of those. */
export function toMs(v) {
  if (v === null || v === undefined || v === "") return NaN;
  if (typeof v === "number") return v < 1e11 ? v * 1000 : v > 1e14 ? v / 1000 : v;
  if (typeof v === "string" && /^\d+(\.\d+)?$/.test(v)) return toMs(Number(v));
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : NaN;
}

/** The last path segment of a working directory, home replaced (projects are shown by folder name only). */
export function projectName(cwd) {
  if (!cwd || typeof cwd !== "string") return null;
  const parts = cwd.replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  let name = parts[parts.length - 1] ?? null;
  // a worktree folder says little: use the repository folder above .claude/worktrees or similar
  const wt = parts.lastIndexOf("worktrees");
  if (wt > 0) name = parts[wt - 1] === ".claude" ? parts[wt - 2] ?? name : parts[wt - 1];
  if (!name || name === basename(home())) return null;
  return name.slice(0, 60);
}

/** Total size of a list of { size }. */
export function sumBytes(files) {
  return files.reduce((s, f) => s + (f.size ?? 0), 0);
}

/** Estimated tokens for a text, for tools that do not record them: about 4 characters per token (OpenAI's rule of thumb). */
export function estimateTokens(text) {
  return typeof text === "string" ? Math.ceil(text.length / 4) : 0;
}
