// A minimal ZIP reader for the data exports people download from ChatGPT and Claude.ai. Isomorphic: runs in Node (the
// CLI's collector reads only a zip's tail and the entries it needs) and in the browser (a file dropped on the page);
// no node: imports. Decompression is injected: Node passes zlib.inflateRawSync, the browser DecompressionStream
// ("deflate-raw").
//
// Invariants: reads only the structures it names (end of central directory, ZIP64 locator and record, central
// directory, one local header); never decompresses an entry it was not asked for; stored (0) and deflate (8) only;
// sizes past 2^53 are not supported (files over 4 GB work when their ZIP64 sizes fit in a double). Never throws from
// listZip (an unreadable zip lists as []); readZipEntry throws on a bad local header or an unsupported method.

const SIG_EOCD = 0x06054b50;
const SIG_Z64_LOCATOR = 0x07064b50;
const SIG_Z64_EOCD = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const MAX16 = 0xffff;
const MAX32 = 0xffffffff;

function view(u8) {
  return new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
}

/**
 * Where the central directory is, from a zip's last bytes: { offset, size, count } (absolute file offsets), or null
 * when no end-of-central-directory record is found. `tail` is the end of the file and `tailStart` its offset in the
 * file (0 when `tail` is the whole file). Reading the last 128 KB is always enough unless the zip comment is huge.
 */
export function findCentralDirectory(tail, tailStart = 0) {
  if (!tail || tail.length < 22) return null;
  const v = view(tail);
  const min = Math.max(0, tail.length - 22 - 65535);
  for (let i = tail.length - 22; i >= min; i--) {
    if (v.getUint32(i, true) !== SIG_EOCD) continue;
    let count = v.getUint16(i + 10, true);
    let size = v.getUint32(i + 12, true);
    let offset = v.getUint32(i + 16, true);
    if (count === MAX16 || size === MAX32 || offset === MAX32) {
      const loc = i - 20;
      if (loc >= 0 && v.getUint32(loc, true) === SIG_Z64_LOCATOR) {
        const rec = Number(v.getBigUint64(loc + 8, true)) - tailStart;
        if (rec >= 0 && rec + 56 <= tail.length && v.getUint32(rec, true) === SIG_Z64_EOCD) {
          count = Number(v.getBigUint64(rec + 32, true));
          size = Number(v.getBigUint64(rec + 40, true));
          offset = Number(v.getBigUint64(rec + 48, true));
        } else return null;
      }
    }
    return { offset, size, count };
  }
  return null;
}

/**
 * The entries of a central directory (its bytes only): [{ name, method, compressedSize, size, offset }] where offset is
 * the entry's local header. ZIP64 extra fields are applied; folders (names ending in "/") are left out.
 */
export function parseCentralDirectory(cd) {
  const out = [];
  if (!cd) return out;
  const v = view(cd);
  const dec = new TextDecoder();
  let p = 0;
  while (p + 46 <= cd.length && v.getUint32(p, true) === SIG_CENTRAL) {
    const method = v.getUint16(p + 10, true);
    let compressedSize = v.getUint32(p + 20, true);
    let size = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    let offset = v.getUint32(p + 42, true);
    const nameEnd = p + 46 + nameLen;
    if (nameEnd > cd.length) break;
    const name = dec.decode(cd.subarray(p + 46, nameEnd));
    let e = nameEnd;
    const extraEnd = Math.min(cd.length, nameEnd + extraLen);
    while (e + 4 <= extraEnd) {
      const id = v.getUint16(e, true);
      const len = v.getUint16(e + 2, true);
      if (id === 1) {
        let q = e + 4;
        const take = () => {
          if (q + 8 > e + 4 + len) return null;
          const n = Number(v.getBigUint64(q, true));
          q += 8;
          return n;
        };
        if (size === MAX32) size = take() ?? size;
        if (compressedSize === MAX32) compressedSize = take() ?? compressedSize;
        if (offset === MAX32) offset = take() ?? offset;
      }
      e += 4 + len;
    }
    if (!name.endsWith("/")) out.push({ name, method, compressedSize, size, offset });
    p = nameEnd + extraLen + commentLen;
  }
  return out;
}

/** Every file entry of a zip held whole in memory; [] when it is not a readable zip. */
export function listZip(u8) {
  try {
    const cd = findCentralDirectory(u8, 0);
    if (!cd || cd.offset + cd.size > u8.length) return [];
    return parseCentralDirectory(u8.subarray(cd.offset, cd.offset + cd.size));
  } catch {
    return [];
  }
}

/** Bytes from a local header's start to its data: 30 plus the name and extra lengths it states. */
export function localHeaderLength(header) {
  const v = view(header);
  if (header.length < 30 || v.getUint32(0, true) !== SIG_LOCAL) return -1;
  return 30 + v.getUint16(26, true) + v.getUint16(28, true);
}

/**
 * An entry's uncompressed bytes. `u8` holds the zip (or at least the entry's local header and data, with
 * entry.offset relative to it); `inflateRaw(u8) -> Promise<u8> | u8` decompresses raw deflate.
 */
export async function readZipEntry(u8, entry, inflateRaw) {
  const head = localHeaderLength(u8.subarray(entry.offset, entry.offset + 30));
  if (head < 0) throw new Error("not a zip entry (bad local header)");
  const start = entry.offset + head;
  const data = u8.subarray(start, start + entry.compressedSize);
  if (data.length < entry.compressedSize) throw new Error("zip entry is cut short");
  if (entry.method === 0) return data;
  if (entry.method === 8) return await inflateRaw(data);
  throw new Error(`zip entry uses compression method ${entry.method}, which is not supported`);
}
