import { defineConfig } from "tsup";

// One entry, two builds: dist/index.js for `import` and dist/index.cjs for `require`, each with its types
// (index.d.ts, index.d.cts). Nothing is external because nothing is imported besides Node built-ins.
export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["esm", "cjs"],
  platform: "node",
  target: "node20",
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  minify: false,
  treeshake: true,
});
