# GenClass + SvelteKit starter

A SvelteKit 3 (Svelte 5) app with [`@genclass/runtime`](https://www.npmjs.com/package/@genclass/runtime) installed the
recommended way: one import in `src/hooks.client.ts`.

```bash
npm install
npm run dev                          # http://localhost:5173
npm run build && npm run preview     # production build
```

Type a city quickly in the search box. The API route (`src/routes/api/search/+server.ts`) answers in a random
50-900 ms, so an older answer can overwrite a newer one: the classic stale typeahead. Open the browser console to see
what GenClass noticed: one plain-English `[GenClass]` line per finding.

## The one line

`src/hooks.client.ts` (SvelteKit loads it in the browser before the app starts):

```ts
import '@genclass/runtime/auto';
```

That is all the setup. GenClass runs in the browser only: server rendering, hydration and your server code are
untouched. It watches fetch, XHR, WebSocket, EventSource, user input and timers. `npx @genclass/runtime init`
writes the same file into an existing app.

**What it sees in a Svelte app.** Automatic state discovery covers React, Redux and Zustand, not Svelte runes or
stores yet, so GenClass works from the network and user input: duplicate submits, failure storms, retries and
stalls. Decisions that compare a late response with newer data already in your state need that state registered
(`genclass.atom(...)` / `genclass.guard(...)`, see
[State it can protect](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/README.md#state-it-can-protect)).

## Observe, then guard

| mode | import | what it does |
|---|---|---|
| observe (default) | `@genclass/runtime/auto` | reports what it finds; never holds, drops or changes anything |
| guard | `@genclass/runtime/auto/guard` | also prevents failures with small, reversible actions (drop a stale response, keep an accidental second press from the page) when its model is confident |
| heal (experimental) | `@genclass/runtime/auto/heal` | also retries, serves cached data, blocks a runaway request |

Start in observe, watch the console for a while on real traffic, then switch the import to `/auto/guard`. Every action
is logged with its evidence.

## Devtools overlay (opt-in)

The template draws nothing on the page. To see the devtools overlay while you develop, name the import and add the
overlay line at the end of `src/hooks.client.ts`:

```ts
import genclass from '@genclass/runtime/auto';

if (import.meta.env.DEV) import('@genclass/runtime/devtools').then((d) => d.mountDevtools(genclass));
```

## Turning it off

- For one page load: add `?genclass=off` to the URL (nothing is installed).
- For a browser: `localStorage.genclass = "off"`.
- For good: delete `src/hooks.client.ts` and run `npm uninstall @genclass/runtime`.

## Privacy

In a browser, GenClass sends anonymous, redacted diagnostics by default
([TELEMETRY.md](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/TELEMETRY.md)).
To turn that off, add to `src/app.html`'s `<head>`:

```html
<meta name="genclass" content="telemetry=off">
```

## Compatibility

This setup is part of the public compatibility matrix (SvelteKit 3 with Svelte stores, SSR checked): see
[compat/RESULTS.md](https://github.com/genclass-dev/GenClass/blob/main/compat/RESULTS.md).
