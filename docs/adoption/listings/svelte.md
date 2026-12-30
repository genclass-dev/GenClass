# Svelte listings for @genclass/sv

Where the SvelteKit add-on (`packages/sv`, npm `@genclass/sv`) can be listed, with the text to paste. Submit only
after `@genclass/sv@0.1.0` is on npm (`.github/workflows/release-sv.yml` on a `sv-v0.1.0` tag; the first version is
the owner's one publish from the run's `sv-tarball` artifact). On 2026-12-29 it is not (`npm view @genclass/sv`
answers 404). The add-on writes `@genclass/runtime` `^1.0.0`, which npm resolves to `1.0.0`, its `latest` (checked
2026-12-29); the release run stops if that stops being true. The same day the packed add-on
was applied to a new SvelteKit app through `sv` 1.12.1, npm's `latest` (the add-on is built and tested with 1.1.1):
it wrote the dependency, the import in `src/hooks.client.ts` and the telemetry opt-out in `src/app.html`.

## npm keyword search (no submission)

The Svelte CLI docs send people to packages with the `sv-add` keyword
([npmx.dev/search?q=keyword:sv-add](https://www.npmx.dev/search?q=keyword:sv-add)). `packages/sv/package.json`
has it, so publishing is the listing.

## sveltesociety.dev

The submit form (https://sveltesociety.dev/submit) needs a signed-in account, so the field names below were not seen
on the form itself; check them when submitting.

| field | value |
|---|---|
| Type / category | Package (or "Add-on" if the form offers it) |
| Title | @genclass/sv |
| Short description | `npx sv add @genclass` sets up GenClass in a SvelteKit app: it reports race conditions in the browser (stale responses, duplicate submits, failure storms) with a small on-device model. |
| URL | https://github.com/genclass-dev/GenClass/tree/main/packages/sv |
| npm package | @genclass/sv |
| Repository | https://github.com/genclass-dev/GenClass |
| Tags | sv-add, sveltekit, debugging, testing, network, developer-tools |
| License | Apache-2.0 |

Longer description, if the form has one:

> A community add-on for the Svelte CLI. `npx sv add @genclass` adds `@genclass/runtime` and imports it first in
> `src/hooks.client`; nothing is drawn on the page. GenClass watches fetch, XHR, WebSocket,
> EventSource and user input in the browser and reports stale responses, duplicate requests, retries and failure
> storms; it starts in observe mode, which never changes a request. Its model comes with the package: two files from your
> own site, about 0.7 MB (0.4 MB compressed), loaded after the start. The add-on writes GenClass's telemetry opt-out
> unless you choose to send anonymous diagnostics. `npx @genclass/runtime remove` undoes it.

## The GenClass README

One line for the Install section of the root README (under the `npx @genclass/runtime init --no-token` line), once the
add-on is on npm:

```bash
npx sv add @genclass                  # SvelteKit, through the Svelte CLI (telemetry off unless you choose it)
```
