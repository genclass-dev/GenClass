// The scan: find every AI tool's history on this machine (discover: names, sizes, nothing read), then, once the
// person has said yes, read it into one accumulator and return WrappedData (core/model.mjs).
//
// Invariants:
// - discover() reads no file contents; read happens only in collect(), which the CLI calls after the person agrees.
// - One collector failing never stops the others: its source is marked "failed" with the reason.
// - Progress reports real counts only (files, bytes, tokens, prompts so far), at most every 80 ms.

import { createAccumulator } from "../core/model.mjs";
import { providerInfo } from "../core/providers.mjs";
import { COLLECTORS } from "./providers/index.mjs";

/** Every tool a collector looks for, as { id, name }, for "not found: ..." lines. */
export const PROVIDER_NAMES = COLLECTORS.map((c) => ({ id: c.provider, name: providerInfo(c.provider).name }));

/**
 * Every source found on this machine: [{ provider, label, path, files, bytes, ... }]. `only`: provider ids to look for.
 */
export async function discover({ only = null } = {}) {
  const out = [];
  for (const c of COLLECTORS) {
    if (only && !only.includes(c.provider)) continue;
    try {
      const found = await c.discover();
      for (const s of found) out.push({ ...s, provider: s.provider ?? c.provider });
    } catch (e) {
      out.push({ provider: c.provider, label: c.provider, path: null, files: [], bytes: 0, error: String(e?.message ?? e) });
    }
  }
  return out;
}

/**
 * Reads `sources` (from discover) for `year`. onProgress({ phase, provider, label, files, filesTotal, bytes,
 * bytesTotal, tokens, prompts, replies, elapsedMs }). Returns WrappedData.
 * `extra`: functions (acc) => Promise that feed more records. `imports`: paths of ChatGPT or Claude exports the person
 * pointed at (`--import`), read like any other source; one also found by discover is read once.
 */
export async function collect({ year = new Date().getFullYear(), sources, onProgress = () => {}, quotes = true, signal = null, extra = [], imports = [] } = {}) {
  if (imports.length) {
    // ChatGPT and Claude data exports the person pointed at (a .zip, an unzipped folder or its conversations.json):
    // each becomes a Source the export collectors read; a path that is no export is a failed source with the reason
    const { importPath } = await import("./providers/exports.mjs");
    const got = [];
    for (const p of imports) {
      const s = await importPath(p).catch(() => null);
      got.push(s ?? { provider: "import", label: String(p).split(/[\\/]/).pop() || "import", path: p, files: [], bytes: 0, error: "not a ChatGPT or Claude export" });
    }
    sources = [...sources.filter((s) => !got.some((g) => g.path === s.path)), ...got];
  }
  const acc = createAccumulator({ year, quotes });
  const t0 = Date.now();
  const bytesTotal = sources.reduce((s, x) => s + (x.bytes ?? 0), 0);
  const filesTotal = sources.reduce((s, x) => s + (x.files?.length ?? 0), 0);
  let bytes = 0;
  let files = 0;
  let last = 0;
  let current = null;
  const report = (force = false) => {
    const now = Date.now();
    if (!force && now - last < 80) return;
    last = now;
    const c = acc.counts;
    onProgress({ phase: "read", provider: current?.provider ?? null, label: current?.label ?? null, files, filesTotal, bytes, bytesTotal, tokens: c.tokens, prompts: c.prompts, replies: c.replies, elapsedMs: now - t0 });
  };
  const byId = new Map(COLLECTORS.map((c) => [c.provider, c]));
  for (const src of sources) {
    if (signal?.aborted) break;
    current = src;
    const c = byId.get(src.provider);
    const before = acc.counts;
    const b0 = bytes;
    if (!c || src.error) {
      acc.source({ ...src, files: src.files?.length ?? 0, status: "failed", note: src.error ?? "no reader" });
      continue;
    }
    try {
      await c.read(src, acc, {
        since: acc.yearStart,
        signal,
        onBytes: (n) => {
          bytes += n;
          report();
        },
        onFile: () => {
          files++;
          report();
        },
      });
      const after = acc.counts;
      const got = after.prompts - before.prompts + (after.replies - before.replies);
      if (bytes === b0) bytes += src.bytes ?? 0;
      acc.source({ ...src, files: src.files?.length ?? 0, status: got > 0 ? "read" : "empty", note: src.note ?? (got > 0 ? null : `nothing from ${year}`) });
    } catch (e) {
      acc.source({ ...src, files: src.files?.length ?? 0, status: "failed", note: String(e?.message ?? e).slice(0, 200) });
    }
    report(true);
  }
  for (const fn of extra) {
    try {
      await fn(acc);
    } catch (e) {
      acc.source({ provider: "import", label: "import", status: "failed", note: String(e?.message ?? e).slice(0, 200) });
    }
  }
  onProgress({ phase: "analyze", provider: null, files, filesTotal, bytes, bytesTotal, ...acc.counts, elapsedMs: Date.now() - t0 });
  const data = acc.finish();
  data.scan = { ms: Date.now() - t0, bytes, files };
  return data;
}

export { COLLECTORS };
