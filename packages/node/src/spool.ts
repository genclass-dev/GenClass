// Bodies that could not be sent when the process ended, kept on disk until the next `init` with the same key sends
// them.
//
// Invariants:
// - Files live in one directory under os.tmpdir(), readable by the user only, named by a hash of the endpoint and
//   the key (never the key itself; a body holds no key). An `init` reads only its own key's files.
// - The directory is used only when it is a real directory (not a link) owned by this user and writable by no one
//   else: on a /tmp shared by several users, another user could otherwise make it first and plant files or links
//   in it. A file is created new (never through an existing name or link) and read only when it is a regular file.
// - Bounded: a file is at most FILE_MAX bytes, at most FILES_MAX files are kept (the oldest go first), and a file
//   older than AGE_MAX is deleted unread (the collector would not take its times).
// - A file is claimed by renaming it before it is read, so two processes that start together never send it twice.
//   A file that could not be sent is put back for the next start. A claim whose process ended before it finished
//   (CLAIM_STALE_MS after the rename) is taken over by the next start, so claims never pile up.
// - Writing is synchronous (it runs while the process ends); reading is asynchronous. Nothing here throws.

import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat, readdir, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

export const FILE_MAX = 1024 * 1024;
export const FILES_MAX = 20;
export const AGE_MAX = 7 * 86_400_000;
/** A claim this old (since its rename) belongs to a process that ended while it was sending. */
export const CLAIM_STALE_MS = 5 * 60_000;

/** The prefix of a key's files: 16 hex characters of a hash of the endpoint and the key. */
export const spoolPrefix = (url: string, key: string): string => createHash("sha256").update(`${url}\n${key}`).digest("hex").slice(0, 16);

const CLAIM = /^(.{1,200}\.json)\.\d{1,10}\.claim$/;

/** A directory this user owns and no one else can write to; false for a link or anything else. */
function ownDir(st: { isDirectory(): boolean; isSymbolicLink(): boolean; uid: number; mode: number }): boolean {
  if (st.isSymbolicLink() || !st.isDirectory()) return false;
  if (typeof process.getuid !== "function") return true; // Windows: the user's own temp directory
  return st.uid === process.getuid() && (st.mode & 0o022) === 0;
}

export class Spool {
  constructor(
    readonly dir: string,
    private readonly prefix: string,
  ) {}

  /** Whether a name is one of this key's files or claims. */
  private mine(f: string): boolean {
    return f.startsWith(`${this.prefix}-`) && (f.endsWith(".json") || CLAIM.test(f));
  }

  /** Writes one body. false when it could not be written, is too large, or the directory is not safe to use. */
  writeSync(json: string): boolean {
    try {
      if (Buffer.byteLength(json) > FILE_MAX) return false;
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      if (!ownDir(lstatSync(this.dir))) return false;
      this.pruneSync();
      const name = `${this.prefix}-${Date.now()}-${process.pid}-${randomBytes(4).toString("hex")}.json`;
      // "wx": a new file, never through a name (or a link) that is already there
      writeFileSync(join(this.dir, name), json, { mode: 0o600, flag: "wx" });
      return true;
    } catch {
      return false;
    }
  }

  private pruneSync(): void {
    try {
      const mine = readdirSync(this.dir)
        .filter((f) => this.mine(f))
        .sort();
      for (const f of mine.slice(0, Math.max(0, mine.length - (FILES_MAX - 1)))) {
        try {
          // a fresh claim is being sent by a live process: it is left to it
          if (CLAIM.test(f) && Date.now() - statSync(join(this.dir, f)).ctimeMs < CLAIM_STALE_MS) continue;
          unlinkSync(join(this.dir, f));
        } catch {
          /* already gone */
        }
      }
    } catch {
      /* no directory yet */
    }
  }

  /**
   * Sends this key's files, oldest first. `send` resolves to "sent", "refused" (the collector will never take it:
   * the file is deleted) or "failed" (the file is kept for the next start). Resolves to the number of files sent.
   */
  async drain(send: (json: string) => Promise<"sent" | "refused" | "failed">, now = Date.now()): Promise<number> {
    let sent = 0;
    let names: string[];
    try {
      if (!ownDir(await lstat(this.dir))) return 0;
      names = (await readdir(this.dir)).filter((f) => this.mine(f)).sort();
    } catch {
      return 0;
    }
    for (const name of names.slice(-FILES_MAX)) {
      const stale = CLAIM.exec(name);
      const file = join(this.dir, stale ? stale[1]! : name);
      const from = join(this.dir, name);
      const claimed = `${file}.${process.pid}.claim`;
      try {
        if (stale) {
          const st = await lstat(from);
          if (now - st.ctimeMs < CLAIM_STALE_MS) continue; // another process is sending it
        }
        await rename(from, claimed);
      } catch {
        continue; // another process took it
      }
      try {
        const st = await lstat(claimed);
        if (!st.isFile() || now - st.mtimeMs > AGE_MAX || st.size > FILE_MAX) {
          await unlink(claimed);
          continue;
        }
        const json = await readFile(claimed, "utf8");
        const out = await send(json);
        if (out === "failed") await rename(claimed, file);
        else {
          await unlink(claimed);
          if (out === "sent") sent++;
        }
      } catch {
        try {
          await unlink(claimed);
        } catch {
          /* already gone */
        }
      }
    }
    return sent;
  }
}
