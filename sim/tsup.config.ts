import { defineConfig } from "tsup";

export default defineConfig({
  entry: { gen: "src/gen.ts", worker: "src/gen/worker.ts", index: "src/index.ts", visits: "src/visits.ts", smoke: "src/dev/smoke.ts", shares: "src/dev/shares.ts" },
  format: ["esm"],
  target: "node22",
  platform: "node",
  splitting: true,
  sourcemap: true,
  clean: true,
  dts: false,
  external: ["@genclass/runtime", "onnxruntime-node", "onnxruntime-web"],
  banner: { js: "" },
});
