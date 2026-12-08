// Builds the Wrapped web app for genclass.dev: dist/web/app.js (genclass.dev/wrapped/me), dist/web/share.js (a
// published card's page), dist/web/app.css, and dist/worker/wrapped-core.mjs (what the site's worker needs to check a
// public artifact and draw its card on the server). The site copies dist/ in (genclass-site: site/scripts/wrapped.sh).

import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));
// start clean: the chunks are named by content, so an old build would leave its chunks beside the new ones
rmSync(here("./dist"), { recursive: true, force: true });
mkdirSync(here("./dist/web"), { recursive: true });
mkdirSync(here("./dist/worker"), { recursive: true });

const common = { bundle: true, format: "esm", minify: true, legalComments: "none", logLevel: "warning", charset: "utf8" };
await build({ ...common, entryPoints: { app: here("./src/web/app.mjs"), share: here("./src/web/share-page.mjs") }, outdir: here("./dist/web"), platform: "browser", target: ["es2022", "safari16"], splitting: true, chunkNames: "chunk-[hash]" });
await build({ ...common, entryPoints: [here("./src/web/app.css")], outfile: here("./dist/web/app.css"), loader: { ".css": "css" } });
// the pages ask for app.js and app.css with ?v=<this hash>, so a new release is never served from an old cache
const hash = createHash("sha256");
for (const f of ["web/app.js", "web/share.js", "web/app.css"]) hash.update(readFileSync(here(`./dist/${f}`)));
const version = hash.digest("hex").slice(0, 12);
writeFileSync(here("./dist/web/version.txt"), `${version}\n`);
await build({ ...common, minify: false, entryPoints: [here("./src/worker/index.mjs")], outfile: here("./dist/worker/wrapped-core.mjs"), platform: "neutral", target: "es2022", define: { __WRAPPED_ASSETS__: JSON.stringify(version) } });

console.log(`assets version ${version}`);
for (const f of ["web/app.js", "web/share.js", "web/app.css", "worker/wrapped-core.mjs"]) console.log(`dist/${f} ${(statSync(here(`./dist/${f}`)).size / 1024).toFixed(0)} KB`);
