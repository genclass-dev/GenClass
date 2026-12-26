// What "@genclass/runtime" and the harness's own names stand for in a bundle: for build.mjs and for the open-source apps
// (corpus/rebundle.mjs, corpus/vite.oss.config.mjs).

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const SHARED = join(dirname(fileURLToPath(import.meta.url)), "apps/_shared");
const stub = join(SHARED, "onnx-stub.ts");

/** `rt`: packages/runtime/src of the library to build in. Longer names come first: some bundlers take the first that fits. */
export const runtimeAlias = (rt) => ({
  // what an app imports: the adapter, or plain state where the page runs without handing over its stores (way.ts)
  ...Object.fromEntries(["react", "redux", "zustand"].flatMap((x) => [[`@genclass/runtime/${x}-adapter`, join(rt, `adapters/${x}.ts`)], [`@genclass/runtime/${x}`, join(SHARED, `${x}.ts`)]])),
  "@genclass/runtime/auto-start": join(rt, "cdn/auto-start.ts"),
  "@genclass/runtime": join(rt, "index.ts"),
  "@realapps/genclass": join(SHARED, "genclass.ts"),
  "onnxruntime-web/webgpu": stub,
  "onnxruntime-web/wasm": stub,
  "onnxruntime-web": stub,
});

/** The overlay and the sinks of the one line load when a page asks for them; these pages never do. */
export const lazyParts = {
  name: "lazy-parts",
  setup(x) {
    x.onResolve({ filter: /^(\.\/sinks-load|\.\.\/devtools\/index)\.js$/ }, (a) => (a.kind === "dynamic-import" ? { path: a.path, external: true } : undefined));
  },
};
