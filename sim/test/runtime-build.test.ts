// The sim runs the built runtime (packages/runtime/dist, not in git), so a clone can test and generate with an older one
// than the source beside it. The build's source maps carry the source it was made of.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const RUNTIME = fileURLToPath(new URL("../../packages/runtime/", import.meta.url));

/** Source files that `entry`, and what it imports, were built from and that read otherwise today. */
function older(entry: string, src: string): string[] {
  const out = new Set<string>();
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file) || !existsSync(file)) return;
    seen.add(file);
    const js = readFileSync(file, "utf8");
    for (const m of js.matchAll(/(?:from|import)\s*\(?\s*["'](\.\.?\/[^"']+)["']/g)) visit(resolve(dirname(file), m[1]!));
    // a map that the file does not name is left from an earlier build
    if (!/\/\/# sourceMappingURL=\S+\s*$/.test(js) || !existsSync(`${file}.map`)) return;
    const map = JSON.parse(readFileSync(`${file}.map`, "utf8")) as { sources: string[]; sourcesContent?: string[] };
    map.sources.forEach((s, i) => {
      const at = resolve(dirname(file), s);
      const was = map.sourcesContent?.[i];
      if (!at.startsWith(src) || was === undefined) return;
      if (!existsSync(at) || readFileSync(at, "utf8") !== was) out.add(at.slice(src.length));
    });
  };
  visit(entry);
  return [...out].sort();
}

it.skipIf(!!process.env.GENCLASS_RUNTIME)("the runtime the sim runs is built from the source beside it (else: npm run build -w @genclass/runtime)", () => {
  expect(older(join(RUNTIME, "dist/index.js"), join(RUNTIME, "src/"))).toEqual([]);
});
