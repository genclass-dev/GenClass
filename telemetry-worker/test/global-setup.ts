// Before any test file runs: GenClass's docs as Cluks reads them (scripts/cluks-docs.mjs -> generated/cluks-docs.ts),
// as Wrangler makes them before it bundles (wrangler.toml [build]).
// @ts-expect-error a plain ESM script, no types
import { generate } from "../scripts/cluks-docs.mjs";

export default function setup(): void {
  generate();
}
