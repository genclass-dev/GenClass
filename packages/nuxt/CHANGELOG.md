# Changelog

## 0.1.0

- First version: a Nuxt module (`@nuxt/kit`, built with `@nuxt/module-builder`) that installs
  [`@genclass/runtime`](https://www.npmjs.com/package/@genclass/runtime) the recommended way, in the browser only.
  From the `genclass` key of `nuxt.config` (`mode`, `token`, `telemetry`, `devtools`) it generates one client-only
  plugin that imports the runtime's own zero-code entry (`@genclass/runtime/auto`, or `/auto/guard` for
  `mode: "guard"`) first, before the app's own plugins; `token` and `telemetry` are written to
  `window.GENCLASS_CONFIG` by a module imported before the runtime. Nothing is drawn on the page by default
  (`devtools: "never"`, owner, 2026-11-16); the devtools overlay is opt-in: `"dev"` loads it in `nuxt dev` only,
  `"always"` also in production. Nothing runs on the server. `@genclass/runtime` is a peer dependency (`>=0.3.0`,
  npm's `latest` since 2026-12-05: `npm install @genclass/runtime`; 0.2.x has no token, dashboard or analytics and
  does not satisfy it, and neither do the 0.3.0 prereleases). Tested with Nuxt 4.6; the module declares
  `nuxt: ">=3.17.0"`.
- Released by `.github/workflows/release-nuxt.yml` on a `nuxt-v<version>` tag. Before it publishes, the run builds
  the fixture app, installs the packed tarball next to the runtime `npm install @genclass/runtime` gets, and stops
  if that runtime is outside the peer range. This first version is published once from the tarball that run builds
  (npm sets up trusted publishing from a package that exists); later versions are published by the run itself, with
  npm provenance.
