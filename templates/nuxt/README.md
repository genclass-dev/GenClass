# GenClass + Nuxt starter

A Nuxt 4 app with [`@genclass/runtime`](https://www.npmjs.com/package/@genclass/runtime) installed the recommended
way for Nuxt: the [`@genclass/nuxt`](https://www.npmjs.com/package/@genclass/nuxt) module, one line in
`nuxt.config.ts`.

**`@genclass/nuxt` is not on npm yet, so `npm install` stops here today.** Until it is: take the `@genclass/nuxt` line
out of `package.json`, take `modules` and `genclass` out of `nuxt.config.ts`, and add `plugins/genclass.client.ts` with
the two lines the module would generate:

```ts
import "@genclass/runtime/auto";

export default defineNuxtPlugin(() => {});
```

```bash
npm install
npm run dev                                     # http://localhost:3000
npm run build && node .output/server/index.mjs  # production build
```

Type a city quickly in the search box. The API route (`server/api/search.get.ts`) answers in a random 50-900 ms, so an
older answer can overwrite a newer one: the classic stale typeahead. Open the browser console:
`[GenClass] Model ready` says that it is running, and every finding is one plain-English `[GenClass]` line. It does not
name every stale answer: registering your app's state helps ("What it sees" below).

## The one line

`nuxt.config.ts`:

```ts
export default defineNuxtConfig({ modules: ["@genclass/nuxt"] });
```

The module adds one client-only plugin, before your own plugins, whose first line is `import "@genclass/runtime/auto"`:
GenClass is installed when the entry chunk runs, before Nuxt creates the app and before any component's first request.
It runs in the browser only: server rendering, Nitro routes and prerendering are untouched. It watches fetch, XHR,
WebSocket, EventSource, user input and timers. `npx @genclass/runtime init` installs GenClass in an existing Nuxt
project without the module (a `plugins/genclass.client.ts` with the same line).

**What it sees in a Nuxt app.** Automatic state discovery covers React, Redux and Zustand, not Vue refs or Pinia
yet, so in a Nuxt app GenClass works from the network, user input and what the page shows: stale typeahead responses,
duplicate submits, failure storms, retries and stalls. Decisions that compare a late response with newer data already
in your state need that state registered (`genclass.atom(...)` / `genclass.guard(...)`, see
[State it can protect](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#state-it-can-protect)).

## Observe, then guard

| mode | config | what it does |
|---|---|---|
| observe (default) | `genclass: {}` | reports what it finds; never holds, drops or changes anything |
| guard | `genclass: { mode: "guard" }` | also prevents failures with small, reversible actions (drop a stale response, keep an accidental second press from the page) when its model is confident |

Start in observe, watch the console for a while on real traffic, then switch to `guard`. Every action is logged with
its evidence.

## Devtools overlay (opt-in)

The module draws nothing on the page. To see the devtools overlay under `nuxt dev` only, set the option in
`nuxt.config.ts`:

```ts
genclass: { devtools: "dev" },
```

Nuxt's own devtools are off in this starter so the page shows only the app; turn them back on if you like.

## Turning it off

- For one page load: add `?genclass=off` to the URL (nothing is installed).
- For a browser: `localStorage.genclass = "off"`.
- For good: remove the module from `nuxt.config.ts`.

## Privacy

In a browser, GenClass sends anonymous, redacted diagnostics by default
([TELEMETRY.md](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/TELEMETRY.md)).
To turn that off, pass the option in `nuxt.config.ts`:

```ts
genclass: { telemetry: false },
```

## Compatibility

Nuxt 4.6 with the module. The module declares `nuxt: ">=3.17.0"`; Nuxt 3 is not tested. Vue 3 + Vite with Pinia is
part of the public [compatibility matrix](https://github.com/genclass-dev/GenClass/blob/main/compat/RESULTS.md).
