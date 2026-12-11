# Changelog

## 0.1.0

- First version: a community add-on for the Svelte CLI, `npx sv add @genclass` and `npx sv create --add @genclass`.
  SvelteKit only (`unsupported("Requires SvelteKit")` elsewhere).
- Adds `@genclass/runtime` `^0.3.0` to `dependencies`, what `npm install @genclass/runtime` writes since 0.3.0
  became npm's `latest` on 2026-12-05 (a project that lists it under `devDependencies` keeps it there; a stricter
  existing range stays).
- `src/hooks.client.(ts|js)`: `import "@genclass/runtime/auto"` (`/auto/guard` with `mode: guard`) as the first
  statement, and nothing else: the add-on never adds the devtools overlay (owner, 2026-11-16: nothing GenClass sets
  up is drawn on a page). A missing file is created as one marked block; an existing file keeps its code. An existing
  `/auto` import is re-pointed at the chosen mode instead of being duplicated.
- `src/app.html`: `<meta name="genclass" content="telemetry=off" />` unless `telemetry: yes` (default `no`). An
  existing genclass meta tag gets `telemetry=off` added instead.
- Everything added carries the `genclass:init` marker, so `npx @genclass/runtime remove` takes it out byte for byte.
  Running the add-on again with the same answers changes nothing.
- Next steps say what the model download costs, whether diagnostics are sent, and how to undo the setup.
- Bundled with `@sveltejs/sv-utils` 1.0.2 (one file, `sv` external); no dependencies of its own.
- `package.json`: `exports` no longer names `./dist/index.d.ts`. The build writes no type file (the Svelte CLI loads
  the add-on, nothing imports it), so the entry pointed at a file that was never in the package.
- Released by `.github/workflows/release-sv.yml` on a `sv-v<version>` tag. Before it publishes, the run applies the
  packed add-on to a new SvelteKit app through the Svelte CLI that `npx sv` gets that day, and stops if the runtime
  `npm install @genclass/runtime` gets is outside the range the add-on writes. This first version is published once
  from the tarball that run builds (npm sets up trusted publishing from a package that exists); later versions are
  published by the run itself, with npm provenance.
