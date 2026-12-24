# Changelog

## 0.1.0

- First version: an Astro integration that installs
  [`@genclass/runtime`](https://www.npmjs.com/package/@genclass/runtime) the recommended way, in the browser only.
  In `astro:config:setup` it injects, as a `page` script on every page, the runtime's own zero-code entry
  (`@genclass/runtime/auto`, or `/auto/guard` for `mode: "guard"`); `token` and `telemetry` are written to
  `window.GENCLASS_CONFIG` by a virtual module imported before the runtime. Nothing is drawn on the page by
  default (`devtools: "never"`, owner, 2026-11-16); the devtools overlay is opt-in: `"dev"` loads it under `astro dev`
  only, `"always"` also in builds. Nothing runs on the server. `astro` (4 or later; tested with 7.4) and
  `@genclass/runtime` (`>=0.3.0`, npm's `latest` since 2026-12-05: `npm install @genclass/runtime`; 0.2.x and the
  0.3.0 prereleases do not satisfy it) are peer dependencies. Keywords `astro-integration` and `withastro` for the
  integrations library and `astro add`.
- The runtime modules the script imports are added to Vite's `optimizeDeps.include`: the injected script is a virtual
  module Vite's dependency scan does not see, and without this `astro dev` discovered them on the first page request
  and re-optimized with a reload (a "504 Outdated Optimize Dep" console error on a cold start).
- Released by `.github/workflows/release-astro.yml` on an `astro-v<version>` tag. Before it publishes, the run
  builds the fixture site, installs the packed tarball next to the runtime `npm install @genclass/runtime` gets, and
  stops if that runtime is outside the peer range or a keyword the integrations library reads is missing. This first
  version is published once from the tarball that run builds (npm sets up trusted publishing from a package that
  exists); later versions are published by the run itself, with npm provenance.
