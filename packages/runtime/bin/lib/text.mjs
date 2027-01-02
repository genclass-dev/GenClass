// Reading and writing a project's text files without harming one that is not UTF-8 (owner: INSTALL).
//
// A page or a source file can be in an older encoding (Windows-1252, ISO-8859-1, Shift_JIS) or in UTF-16 (Windows
// Notepad's "Unicode"). Read as UTF-8, every byte that is not UTF-8 turns into U+FFFD, and writing the file back
// destroys it for good: "Café" became "Caf\uFFFD", and `remove` could not bring it back. So a file is decoded by what
// its bytes are and written back the same way.
//
// Invariants:
// - `decode` then `encode` with the same encoding gives back the same bytes, whatever the file is: bytes that are no
//   valid UTF-8 are read one byte per character ("latin1"), which loses nothing. What the installer adds is ASCII, so
//   it means the same in every one of these encodings.
// - `writeText` goes by the file that is there, so nothing has to remember how it was read. A new file is UTF-8.
// - `keepBytes` is how several files are written all or none: a write that fails half way (a full disk) has already
//   emptied its file, so the bytes are put back, not the text, and what could not be put back is named, never denied.

import { isUtf8 } from "node:buffer";
import { existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

/** How a file's bytes hold text: "utf16le" or "utf16be" by its byte order mark, "utf8", or "latin1" (any older encoding, byte by byte). */
export function encodingOf(bytes) {
  // an odd byte at the end is no UTF-16, whatever its first two say
  const pairs = bytes.length >= 2 && bytes.length % 2 === 0;
  if (pairs && bytes[0] === 0xff && bytes[1] === 0xfe) return "utf16le";
  if (pairs && bytes[0] === 0xfe && bytes[1] === 0xff) return "utf16be";
  return isUtf8(bytes) ? "utf8" : "latin1";
}

/** The text in a file's bytes. */
export function decode(bytes, encoding = encodingOf(bytes)) {
  if (encoding === "utf16be") return Buffer.from(bytes).swap16().toString("utf16le");
  return Buffer.from(bytes).toString(encoding);
}

/** The bytes of `text` in `encoding`. Throws when an older encoding has no byte for a character. */
export function encode(text, encoding) {
  if (encoding === "utf16be") return Buffer.from(text, "utf16le").swap16();
  if (encoding === "latin1" && /[^\u0000-\u00ff]/.test(text)) throw new Error("the file is not UTF-8, and what would be written to it does not fit its encoding");
  return Buffer.from(text, encoding);
}

/**
 * The largest file that is read as a source, in bytes: larger ones are generated. A page may be a whole exported site
 * with its pictures in it. init edits nothing larger, because remove would not find it again.
 */
export const maxSource = (path) => (/\.html?$/i.test(path) ? 5_000_000 : 1_000_000);

/** A file's text, or null when it cannot be read. */
export function readText(path) {
  try {
    return decode(readFileSync(path));
  } catch {
    return null;
  }
}

/** Writes `text`, in the encoding of the file that is there (a new file: UTF-8). A write that fails leaves the file as it was. */
export function writeText(path, text) {
  let there = null;
  try {
    there = readFileSync(path);
  } catch {
    /* a new file */
  }
  const bytes = encode(text, there && there.length ? encodingOf(there) : "utf8");
  try {
    writeFileSync(path, bytes);
  } catch (e) {
    // the file was emptied before the write failed
    try {
      if (there && !readFileSync(path).equals(there)) writeFileSync(path, there);
    } catch {
      /* the caller says that it failed; keepBytes looks again and keeps a copy */
    }
    throw e;
  }
}

/**
 * Remembers `files` as they are now (a file that is not there: that it is not) and returns `putBack()`, which makes
 * them so again and returns the ones it could not: `[{ file, copy }]`, `copy` a file with its old bytes, or null when
 * that could not be written either. Throws when a file that is there cannot be read.
 */
export function keepBytes(files) {
  const was = new Map();
  for (const file of files) {
    if (was.has(file)) continue;
    let top = null;
    if (!existsSync(file)) for (let d = dirname(file); !existsSync(d) && dirname(d) !== d; d = dirname(d)) top = d;
    was.set(file, { bytes: existsSync(file) ? readFileSync(file) : null, top });
  }
  const same = (file, bytes) => {
    try {
      return bytes ? readFileSync(file).equals(bytes) : !existsSync(file);
    } catch {
      return false;
    }
  };
  return function putBack() {
    const lost = [];
    for (const [file, { bytes, top }] of was) {
      try {
        if (!same(file, bytes)) {
          if (bytes) writeFileSync(file, bytes);
          else rmSync(file, { force: true });
        }
        // the folders made for it, while nothing else is in them
        if (top) for (let d = dirname(file); existsSync(d); d = dirname(d)) {
          rmdirSync(d);
          if (d === top) break;
        }
      } catch {
        /* checked below */
      }
      if (same(file, bytes)) continue;
      let copy = null;
      if (bytes) {
        try {
          copy = join(mkdtempSync(join(tmpdir(), "genclass-")), basename(file));
          writeFileSync(copy, bytes);
        } catch {
          copy = null;
        }
      }
      lost.push({ file, copy });
    }
    return lost;
  };
}
