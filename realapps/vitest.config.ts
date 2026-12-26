import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { runtimeAlias } from "./runtime-alias.mjs";

const rt = (p: string) => fileURLToPath(new URL(`../packages/runtime/src/${p}`, import.meta.url));
export default defineConfig({
  resolve: { alias: { ...runtimeAlias(rt("")), "@rt/fields": rt("state/fields.ts"), "@rt/questions": rt("situation/questions.ts"), "@rt/reflex-features": rt("reflex/features.ts"), "@rt/reflex-senses": rt("reflex/senses.ts") } },
  test: { include: ["test/**/*.test.ts"], testTimeout: 60000 },
});
