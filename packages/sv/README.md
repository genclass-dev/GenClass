# @genclass/sv

A community add-on for the [Svelte CLI](https://svelte.dev/docs/cli/sv-add) that sets up
[GenClass](https://github.com/genclass-dev/GenClass) in a SvelteKit app. GenClass is a browser library that
reports race conditions while your app runs: a stale response landing over newer data, duplicate submits, failure
storms, retries and stalls.

> [!IMPORTANT]
> Svelte maintainers have not reviewed community add-ons for malicious code. This one is open source:
> [packages/sv](https://github.com/genclass-dev/GenClass/tree/main/packages/sv). Read it before you run it.

## Install

<!-- @genclass/sv on npm: delete from here to "end of the note" -->
**`@genclass/sv` is not on npm yet**, so the `sv` commands below fail today. Until it is, GenClass's own command makes the
same setup (observe mode, no diagnostics) and shows the change first:

```sh
npx @genclass/runtime init --no-telemetry     # add --mode guard for guard mode
```

It writes the telemetry opt-out to `src/genclass.config.ts` instead of `src/app.html`; everything else on this page
holds, and [Remove it](#remove-it) works the same. Once the add-on is released:
<!-- end of the note -->

```sh
npx sv add @genclass
```

Or when you create the app:

```sh
npx sv create --add @genclass
```

On Windows PowerShell, quote it: `npx sv add '@genclass'`. The add-on only works in SvelteKit projects; in a plain
Svelte + Vite project it stops with "Requires SvelteKit".

## What it changes

| file | change |
|---|---|
| `package.json` | adds `@genclass/runtime` `^1.0.0` to `dependencies` (what `npm install @genclass/runtime` writes today; the range takes later 1.x) |
| `src/hooks.client.ts` (or `.js`) | `import "@genclass/runtime/auto";` as the first line. Creates the file if the app has none; an existing file keeps all its code |
| `src/app.html` | with telemetry off (the default): `<meta name="genclass" content="telemetry=off" />` in `<head>` |

SvelteKit runs `src/hooks.client` in the browser before the app starts, so GenClass is installed before your
components and stores. Server rendering, hydration and your server code are not touched. Nothing is drawn on your
pages: the add-on never adds GenClass's devtools overlay.

Every line it adds carries the `genclass:init` marker that `npx @genclass/runtime init` writes, so GenClass's own
CLI recognises the setup and can take it out again. Running the add-on twice adds nothing twice; running it again
with other answers switches the mode or the telemetry line in place.

## Options

| option | values | default |
|---|---|---|
| `mode` | `observe`: reports what it finds and never holds, drops or changes a request. `guard`: also prevents some failures with small, reversible actions (drop a stale response, reuse a duplicate's result, keep a double click from counting twice) when its model is confident; every action is logged with its evidence | `observe` |
| `telemetry` | `yes`: GenClass's default, anonymous diagnostics from your deployed site. `no`: writes the opt-out | `no` |

```sh
npx sv add @genclass="mode:guard+telemetry:no"
```

Start in observe, watch the console on real traffic, then switch to guard. The runtime also has an
experimental `heal` mode, which this add-on does not offer: change the import to `@genclass/runtime/auto/heal`
yourself.

## What happens in the browser

- **What a page loads.** After the start, GenClass loads two files of the package from your own site: about 0.7 MB,
  0.4 MB compressed. There is no worker, no WebAssembly and no download from another host. The larger text model
  (about 13 MB from jsDelivr) loads only when your code needs it (for example `rt.ask()`). For a strict
  Content-Security-Policy or to serve that model yourself, see
  [self-hosting](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#content-security-policy-and-self-hosting).
- **The console.** One line when the model is ready (`[GenClass] Model ready (...). Mode: observe.`), then one
  plain-English line per finding. Nothing is drawn on the page.
- **What it sees in Svelte.** Automatic state discovery covers React, Redux and Zustand, not Svelte runes or stores
  yet, so in SvelteKit GenClass works from the network and user input. To compare a late response with newer data in
  your state, register that state (`genclass.atom(...)`, see
  [State it can protect](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#state-it-can-protect)).

## What GenClass sends, and why this add-on turns it off

With telemetry on, GenClass sends anonymous diagnostics about its own decisions to the GenClass maintainers: the
trigger, the diagnosis and its confidence, the chosen action, latency and counts, plus your site's hostname and the
route with ids replaced by `:id`. No text from the page unless the app opts in. It never sends from `localhost`,
private networks or `*.local` / `*.test` hosts, browsers with Global Privacy Control are never collected, and it
never feeds a decision. The full list is in
[TELEMETRY.md](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/TELEMETRY.md).

GenClass itself sends by default. This add-on writes the opt-out unless you answer yes, because `npx sv create --add`
often installs several add-ons in one go, and a site deployed from that scaffold would then send diagnostics from
your visitors' browsers without anyone having decided to. If you want to help improve the model, answer yes, or
delete the meta line later.

Other ways to turn it off: `?genclass=no-telemetry` in the URL (one page load),
`localStorage.setItem("genclass.telemetry", "off")` (one browser), or `window.GENCLASS_CONFIG = { telemetry: false }` in
an inline script in `src/app.html`'s `<head>` (every visitor). `GenClass.init({ telemetry: false })` does nothing here:
the import has already started GenClass.
To turn GenClass off for a page load: `?genclass=off`.

## Remove it

```sh
npx @genclass/runtime remove
```

It deletes the marked lines and the hooks file if the add-on created it, gives `src/app.html` back as it was, and
uninstalls `@genclass/runtime` if nothing else imports or needs it (`@genclass/playwright` does). It changes nothing
if you edited a marked line, and says where. By hand: delete the two marked lines in `src/hooks.client.ts` (or the
file), the marked meta line in `src/app.html`, and run `npm uninstall @genclass/runtime`.

## Development

From the GenClass repository root (Node 20 or later; the end-to-end test also needs pnpm and Chromium):

```sh
npm ci
npm run build -w @genclass/runtime              # the end-to-end test installs this build
npm run build -w @genclass/sv
cd packages/sv
npx vitest run --project unit                   # the edits, no network
npx vitest run --project e2e                    # sv's add-on harness: scaffold, apply, build, Chromium
npx sv add file:../path/to/GenClass/packages/sv   # try it in an app of your own
```

The end-to-end test scaffolds SvelteKit apps in TypeScript and JavaScript with `sv/testing`, applies the add-on,
applies it again (nothing may change), runs `svelte-check`, builds the app, loads the production build in Chromium
(the runtime must be installed, its model must load, and the console must show no errors), then runs
`genclass-runtime remove` and checks that the files are back. `GENCLASS_SV_RUNTIME=registry` installs the runtime
from npm instead of this repository's build.

Apache-2.0.
