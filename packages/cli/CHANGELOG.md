# Changelog

## Unreleased (genclass-alpha after 0.4.0-alpha.0)

Not on npm yet: `npx genclass@alpha` is still 0.4.0-alpha.0 (below), which has 0.3.9's code. This line is merged with
main at 0.3.22 (PR #243), so everything in 0.3.10 to 0.3.22 is in it too: every command on a free account
(genclass.dev's plans.json version 10), `fix <url>` and `scan <url>` without an account, Live Watch, Recordings and the
Heatmap in the terminal, `genclass wrapped`, and `@genclass/runtime` 0.3.0 as the runtime it installs. Its version is
still 0.4.0-alpha.0, whose `cli-v` tag exists: the next alpha needs a version of its own before it is tagged.

- **`genclass privacy` knows Live Watch** (`watch` in `GenClass.init` or `window.GENCLASS_CONFIG`, `watch=on` in the
  meta tag, `data-watch` on the script tag): with it on and the app's key (or an own endpoint), the map lists the
  recordings as a recipient (what they hold, that they send page text, the coarse country and city genclass.dev keeps
  with each, 30 days, the regions its collector refuses), the tab's `sessionStorage` entry, a Live Watch row and the
  Page text it sends in the setup, the opt-outs that stop it, an EU line, and `watch: false` under "To send and keep
  nothing". Under the consent gate it waits for analytics and diagnostics, and its entry for storage too, as the
  runtime now gates it.
- `genclass privacy`: npm's 0.3.0 has no consent gate (the gate is on the alpha line after 0.3.0), so a 0.3.0 script
  tag or install is said to ignore `consent`, and "0.3.0 and earlier ignore it" replaces "0.3.0-beta.6 and earlier".
- `genclass doctor`: signed out, the fixes say the setup needs a sign-in (a free account) and name no plan; the
  setup's "Day to day" list offers `suggest` to every signed-in account (on a server that still sells the command,
  its plan's list instead).
- The commands it prints name `@genclass/runtime` without `@beta` (`npm install @genclass/runtime`, `npx
  @genclass/runtime init`), as 0.3.0 is the stable release. `npx @genclass/runtime remove` of 0.3.0 and earlier still
  refuses a file the Coding agent step linked; `genclass remove` takes it out.
- A setup by hand (an `/auto` import without init's marker, as GenClass's starters have, or a `GenClass.init()` call),
  which the Coding agent step's link leaves to the person, gets 0.3.19's dev-only lines in its entry instead: the
  runtime CLI's `init --agent-link`, which shows them and asks like init's other edits (`--yes` applies).
- After the Coding agent step, "See it work now" is shown whenever GenClass runs in the dev build: also with an
  installed runtime that has no agent entry yet (0.2.x prints its `[GenClass]` lines; the page is listed once the
  upgrade and the lines are in), never while no runtime is installed.
- An installed `genclass` is no longer updated after `privacy`, `doctor` or `flake`, which install nothing and ask
  nothing of npm beyond doctor's own two dist-tag reads (none with `--offline`); the once-a-day update runs after the
  other commands on a terminal.
- **npm description and author.** The description starts with "The genclass command:", and `package.json` names the
  author, GenClass, Inc. Nothing the command does changes.

## 0.4.0-alpha.0 (genclass-alpha)

On npm's `alpha` tag: `npx genclass@alpha` (or `npm install -g genclass@alpha`); `npx genclass` stays on the stable
line. Everything in 0.3.9 is in it too. Fixed in the pre-release check:

- A prerelease never installs itself or replaces an installed `genclass` (and a stable run never replaces an installed
  alpha), the installed copy's refresh honours `NO_UPDATE_NOTIFIER` and `GENCLASS_NO_UPDATE`, and `alpha.10` is newer
  than `alpha.9`.
- Run through npx, the alpha names itself `npx genclass@alpha` in every hint, `--json` included (plain `npx genclass`
  is npm's stable line, which has no `privacy`, `doctor` or `flake`), and says `genclass` only when the installed copy
  is on the alpha line; the help's columns follow the longer name.
- In the walk, the Coding agent step still asks after the diff when it edits the app's own source (the link's import
  line); the MCP server and the skill are written on the step's Enter, as 0.3.9 does.
- A flag where a value should be (`privacy --out --json`) is a missing value, said in one line.
- The Free prompt's help names the free local commands (privacy, doctor, flake).
- Piping the command into a reader that stops early (`genclass help | head`) no longer ends with a stack trace.
- The CLI's tests never reach production genclass.dev (one of them created an app there on every run since 0.2.1).

The alpha line: new commands from a full walk of 0.3.8 against a local genclass.dev, a coding agent fixing a real race
with `genclass fix`'s prompt, and research on what developers ask for and on compliance.

- **`genclass privacy`** (free, no sign-in, no network): what this project's GenClass setup sends from its visitors'
  browsers, to whom, why and for how long; what it keeps on their devices (the learned flows in `localStorage`, the
  model in Cache Storage, the analytics visit id); the opt-outs it honours; what that means for EU, EEA and UK
  visitors (ePrivacy Article 5(3), EDPB Guidelines 2/2023, the CDN's view of IP addresses) and US ones (GPC, CCPA
  service-provider terms, regulated sites); the exact options that make it send and keep nothing; and the
  Content-Security-Policy it needs. Read from the project's files (tests excluded). `--out genclass-privacy.md`
  writes it as Markdown for a privacy policy or a vendor questionnaire; `--json` as data. Not legal advice, and it
  says so. It knows the runtime's consent gate (`consent: "pending"` in the config, `consent=pending` in the meta
  tag, `data-consent` on the script tag): with it, every recipient and stored entry says it waits for the visitor's
  grant, the EU guidance says what the gate does and whether the project's GenClass files call
  `GenClass.consent(...)`, and a new `Consent` row says which applies; without it, `consent: "pending"` is the first
  line under "To send and keep nothing", for sites that need consent.
- **`genclass doctor`** (free): one line per part GenClass added (this command and the `genclass` on the PATH, Node,
  the sign-in, the runtime's version and import order, the diagnostics, the MCP server's pin, the skill, the
  coding-agent link, the bridge, the site's Content-Security-Policy, the test workflow), each with what to run.
  `--fix` writes GenClass's own lines only, after showing them: the MCP pin, the skill while it has its marker, and
  the dev-only coding-agent link where the Coding agent step would write it (below). Two requests to npm's
  registry for dist-tags, `--offline` none.
- **`genclass flake`** (free, local, nothing sent): "is this Playwright test flaky, or is my app racy?" It runs the
  project's own suite (or the tests and arguments given: a file, `file:line`, `--grep`, `--project`, `-c`) through the
  project's own `@genclass/playwright` (`genclass-playwright-run`): once in the natural order, then once per seed
  (`--runs`, default 5) with the app's API requests held for a seeded time, retries off unless `--retries` is given.
  A reporter of its own, added on top of the project's (`--add-reporter`; `--reporter` with both on a Playwright
  without it), writes each attempt to a temporary folder; the race files are read after each run. Per test: passed
  every time; racy (it failed on some runs and a race file of a failing run shows a race: a witness, or the model's
  stale, duplicate or conflict), with the request, the seeds and `genclass flake <file:line> --seed N` to replay one;
  flaky (it failed and GenClass saw no race there, or says it could not watch those runs); broken (it failed every
  time, in the natural order too). It ends with the one replay command and a prompt for the coding agent (on a
  terminal Enter starts it, as `genclass fix` does); `--json` is the same as data, `--print` the prompt alone. Without
  Playwright, `@genclass/playwright` or `@genclass/runtime` it prints the exact install line (npm, pnpm, yarn or bun)
  and exits 2 without running anything. Measured with `test/e2e/flake.e2e.mjs` (a four-test fixture app in a
  temporary folder, Chromium, the built runtime and `@genclass/playwright`; one page, one planted bug): the buggy
  page's test racy on seeds 1, 3 and 4 in each of four runs, the four replays of seed 1 and the four of seed 3
  failing again with the same race, and no race on any of the 72 runs of the three tests on the fixed page (false
  reports on the correct variant: 0), RESULTS.md section 32.
- **The Coding agent step links the dev page too** (`src/agentlink.mjs`): besides `.mcp.json` and the skill, it adds
  `connectAgent` from `@genclass/runtime/agent` right after GenClass's import, in development builds only, so the
  agent's MCP server sees the page on localhost (no more "no connected page" and a round of genclass_setup first). All
  of it is in one preview and asked once (one Enter; `--yes` writes it, and shows it too; without a terminal nothing
  is written). The link is a file of its own next to the entry, `genclass.agent.ts` (`genclass.agent.js` beside a
  JavaScript entry; for Next.js's `pages/_app` in the folder above `pages/`, as init's `genclass.config`): one
  `genclass:init` block with `import { GenClass }`, `import { connectAgent }` and
  `if (<dev check>) connectAgent(GenClass.init());`, `"use client"` first in Next.js, and where init bound `genclass`
  there the agent entry imported behind the check as its devtools line does
  (`import("@genclass/runtime/agent").then(({ connectAgent }) => connectAgent(GenClass.init()))`). The entry gets
  one marked line, `import "./genclass.agent"; // genclass:init` (`./genclass.agent.js` for a JavaScript file),
  right after init's marked `/auto` import or after the block of a file init created: imports stay first, and the
  link runs right after `/auto`, before the app's code. In Astro a second marked `<script>` line. The dev check is
  init's own: `import.meta.env.DEV` (Vite with React, Vue, Svelte, Solid or Preact, SvelteKit, Astro, React Router
  and Remix on Vite), `process.env.NODE_ENV === "development"` (Next.js, Create React App, webpack, rspack, rsbuild,
  parcel), with `typeof window !== "undefined"` where the entry renders on the server too (Next's genclass-init
  component and pages/_app, a Remix or React Router root). Angular, Nuxt's plugin, a plain script tag, another
  bundler, a setup by hand and a `genclass.agent` file of the app's own get the lines to add and where, and nothing
  written. `genclass remove` deletes the link's file and takes the line out (the runtime's `remove` patterns),
  round-tripped in tests for each framework back to the files before init; every file the step writes or edits is
  parsed with esbuild in those tests.
  - No link while the installed `@genclass/runtime` has no `./agent` export (0.2.x, npm's `latest`; or none is
    installed): the step and `doctor` say the upgrade to run first (`npm install @genclass/runtime@beta`), since the
    link would stop the dev server and the build.
  - Plug'n'Play installs (Yarn's default, pnpm's `node-linker=pnp`; no `node_modules`) get the link again: the
    lockfile next to `.pnp.cjs` gives the runtime's version (when it cannot tell which one the app gets, the link is
    planned, as before).
  - Create React App keeps building: the link's call is no longer above the app's imports (react-app's
    `import/first` error).
  - The link no longer reads or changes the app's own code, so it cannot break it: placed after the entry's last
    import, its call joined a `(`, `[` or template line after a block or JSDoc comment in a file without semicolons
    (`connectAgent(...) is not a function`, or the app's start inside the dead branch in production), and it landed
    inside a multi-line import with a comment that names a path, or before import attributes on their own line (the
    dev server and the build failed). Its own file runs right after `/auto` and before the app's code all the same: an
    entry that throws while the page loads, or awaits at the top, is still linked first.
  - Nuxt's lines to add are a marked block for the end of GenClass's plugin, which `genclass remove` takes out with
    the plugin.
  - `genclass remove` gives back an entry file of the app's own that was empty before init (it deleted it once the
    link was in).
  - Only `genclass remove` takes the link out for now: `npx @genclass/runtime@beta remove` (0.3.0-beta.6) refuses a
    linked file and removes nothing until the next runtime release.
- **The step is done** once the MCP server is configured and the link is in, or cannot be added for this framework;
  an agent configured before the link opens the step again for the link alone ("Link your dev page to your coding
  agent"), which writes only it. After it, and in the Dashboard step's waiting text (and `status --json`'s `now`),
  the command says how to see GenClass work before any deploy: start the dev server (the project's own script, as
  `npm run dev`), open the page, read the `[GenClass]` lines in the browser console, and ask the coding agent "is
  GenClass connected?" or to explore a flow for races.
- **The runtime's preview fits the window under the genclass command**: a long diff line folds at its spaces with a
  hanging indent, an address is never split (it starts further left so it fits whole where it can, as the "What is
  sent" link to TELEMETRY.md now does at 80 columns), and init's brief lines and its static-site note follow the
  command's width (`COLUMNS` without a terminal). `genclass-runtime`'s own output is unchanged.
- **The starter templates have a `.gitignore`** (`templates/*`): dependencies, build output, `.env`, `.env.local`
  and `.env.*.local`, `test-results`, `playwright-report` and `.genclass.local` (the app token and private dashboard
  link), so an app copied with `npx degit` never commits them.
- **`genclass suggest`, two safety checks:** `secrets-in-bundle` reads the scripts the live home page ships (same
  origin, not the `nomodule` polyfills, at most 20, 1 MB each; on a Next.js page the chunks of its own components
  first, the framework's runtime last) for secret keys (sk_live_ and sk_test_ keys, named for no one provider since
  Stripe, Clerk and others use them; Stripe restricted, OpenAI, OpenRouter, Anthropic, Supabase sb_secret_ and
  service_role, an AWS key ID with its secret, also as NAME=value in a shipped .env or credentials file, GitHub,
  Slack, SendGrid, private keys) and reports the kind and the script's path, never a value. Placeholders
  (sk_live_xxxx, AWS's ...EXAMPLE IDs), keys providers document and an AWS key ID in a pre-signed link
  (X-Amz-Credential=, AWSAccessKeyId=) are not reported. Scripts left unread (past the 20, or whose request failed,
  timed out or broke off before its end; a key in the part that came is still reported), or longer than 1 MB (one of
  exactly 1 MB is read whole when its end follows within 250 ms; an error or a stall there keeps the 1 MB and counts
  it as longer, never waiting for the request's timeout), make it unknown, not a pass; a home page whose body breaks
  off is a failed request, never an empty page. On 13,473 library files (186 MB of node_modules) it matched
  one, a test certificate's private key (RESULTS.md section 32 records the same match in 13,448 files, 126 MB;
  recall is not measured). Stripe's documented sample test key is no leak in either scanner, but
  `test-keys-live` still fails on a production env file or hosting config that holds it.
  `framework-cve` reads the installed Next.js and react-server-dom-* versions (node_modules, else the npm, pnpm, yarn
  or bun lockfile, this app's own entry in a monorepo's) against CVE-2025-55182 (remote code execution in React
  Server Components; the App Router as Next.js finds it, not a static export) and CVE-2025-29927 (Next.js
  middleware skipped; self-hosted with a middleware file only: Vercel and Netlify count only from their config, the
  linked folder or a deploy workflow, never from a library such as @vercel/otel), with the release that fixes each.
- **A newer genclass** is said in one line when the command opens on a terminal, from a check of npm's dist-tags at
  most once a day (never in CI, piped, `--json`, `--yes`, `NO_UPDATE_NOTIFIER` or `GENCLASS_NO_UPDATE`).
- **The fix prompts** let an agent that can drive a browser do the page loads itself (Playwright from a script kept
  outside the repo, then `whenSettled()`), and only otherwise ask the person; the same sentence is on the dashboard
  page (`telemetry-worker/src/pages.ts`).

Fixed from the walk:

- With `genclass` installed, `help`'s first column was 4 characters short of the rest (the names were shortened
  after the layout); it is laid out with the name as printed.
- `genclass dashboard` said "Problems found 16" where `problems`, `report` and the browser dashboard said 59 for the
  same period: it now counts the measured checks in, like them, with "Of them checks" beside it.
- A server that sells nothing (self-hosted, a local `wrangler dev`) no longer has an app-plan step, and an offer
  without a price no longer prints "Pro is ."
- A mistyped command or option says one line and `npx genclass help`, instead of the whole help.
- `funnels` lines its counts up in one column.

Fixed in `genclass privacy` (and so in `doctor`'s Diagnostics row):

- Options are read only from GenClass's own places (GENCLASS_CONFIG, `GenClass.init({...})`, the Nuxt and Astro
  options, the meta and script tags, the `/auto` import), each key in its own object, comments taken out: another
  library's `endpoint:` or `baseUrl:`, a commented-out `telemetry: false` or a template's "switch to /auto/guard" note
  no longer change the map.
- Nuxt (`@genclass/nuxt`) and Astro (`@genclass/astro`) setups count as installed, with their mode and telemetry.
- Test setup files (`vitest.setup.ts`, `setupTests.ts`, Cypress, Playwright, `spec/`) never count, on Windows too.
- The consent gate is described as working only when the project's runtime has it: 0.3.0-beta.6 and earlier ignore
  `consent`, and the map says so (and stops recommending it) instead of promising that nothing is sent.
- `consent: { model: true }` grants the model at start; only the parts it leaves out wait.
- `breaker: { persist: false }` no longer hides learned flows, and `telemetry.sample` no longer adds a bucket entry.
- ONNX Runtime's wasm is listed from jsDelivr when `model.baseUrl` is set without `ortWasmPaths`.
- A script tag on a CDN names the CDN as a recipient, with its `script-src` line.
- Webhook sinks from the `webhook()` adapter or a same-origin path (`webhook:/genclass`) are listed.
- "Stored on the device" lists what the device section lists (the model in Cache Storage included); learned flows
  name their `sessionStorage` entry; the analytics visit entry is said to have no expiry.
- The EU section says "no recipient to disclose" only when nothing leaves the browser; the opt-outs say they stop
  diagnostics and analytics only; IP addresses are said to reach every recipient, never stored by GenClass; with an
  app key, genclass.dev's row names forwarding and OpenAI (PRIVACY.md).
- SvelteKit's self-host command uses `static/`; the `--out` line says `npx genclass privacy`; options set by code are
  named in a "Not read" row.
- Read as the runtime reads it, so the map never says less is sent: a `telemetry.endpoint` that is not an
  `http(s)://` URL (a path, `//host`, a host without its scheme, one set by code) is diagnostics to genclass.dev, not
  "your own collector" (`doctor` no longer says "your own collector (null)"); `createRuntime({...})` is read with its
  own defaults (no diagnostics, model or visual checks unless set); a regular expression in the options
  (`protect: [/[(]/]`) no longer cuts them short; `data-consent` and `consent=` fail closed as in the runtime (any
  value but `denied`, `granted` and a bare attribute included, is pending).
- Only what certainly applies is read: a whole literal (`window.GENCLASS_CONFIG = {...}`, `GenClass.init({...})`,
  `createRuntime({...})`) at the top level of its script, the Nuxt and Astro options, the meta and script tags and
  the `/auto` import. A `||=` or `??=` default, `Object.assign`, a spread, one key set on its own, an identifier,
  code in a condition or a function, a config set in the module that imports `/auto` (that import runs first) and
  `GenClass.init` options where `/auto` or the script tag already started GenClass are named in the Not read row,
  and for what they may set the map takes the reading that sends and keeps more (diagnostics on to genclass.dev, the
  model from jsDelivr) instead of an opt-out they may not make. `GenClass.init` through a default or namespace import
  counts, so such a project is no longer read as headless.

Fixed in `genclass doctor` and the update notice:

- A Content-Security-Policy with quoted sources (`'self'`) is read whole, so a correct policy is no longer reported as
  blocking GenClass; vercel.json, firebase.json and staticwebapp.config.json are read, as are JS policies built from
  templates, joined arrays and constants, a header's several policies, and only the policies set for the pages.
- Sources are matched the way browsers match them: `https:`, hosts without a scheme, `*.` wildcards, ports and paths.
- The model's worker is checked (`worker-src`, else `child-src`, `script-src`, `default-src`): `'self'`, or `blob:`
  for the script tag, whose tag also needs `script-src`.
- The self-hosting route names the folder: `fetch-model public/genclass-model, then init --model-url /genclass-model/`.
- A runtime hoisted to a workspace root counts as installed, and the MCP server is found in the files `status` reads
  (`.codex/config.toml`, `genclass-mcp`), in the app's folder and at the repository's root.
- A plain HTML site's script tag is the runtime (its version is compared with npm's), and its agent link is not a warning.
- The skill `npx @genclass/mcp init` wrote, or one checked out with CRLF line ends, is current; one from a newer
  `@genclass/mcp` is never replaced by an older copy.
- `--fix` shows each change (its diff) before writing it, with `--yes` too.
- `--json --fix` prints one JSON object (with `fixed`, `failed`, `skipped`), the report on stderr, and never asks.
- Under `npx`, the "genclass on PATH" check runs the installed `genclass`, not npx's own copy.
- Signed out, the fixes name what needs Pro and the free commands (`npx @genclass/runtime@beta init`,
  `npx -y @genclass/mcp@<version> init`).
- After linking the dev page, the agent is asked about the page only when its configuration names GenClass's server.
- An alpha build is compared with the `alpha` dist-tag as well as `latest`, in `doctor` and in the update notice,
  which then says `npm install -g genclass@alpha`.
- A policy set for a section of the site (`/app/*`) is checked again, as GenClass runs on those pages too; only
  policies for API routes and static files (`/api/*`, `/assets/*`, `*.js`) are left out.
- An API-only policy is no longer reported as blocking GenClass when its folder is not the pattern's first part
  (`/(api|trpc)/(.*)`, `/(api|trpc)(.*)`, Next.js's `/:all*(svg|jpg|png)`); a route GenClass cannot tell serves pages
  (`/:locale/api/:path*`, `/admin/api/(.*)`, a source built at run time such as `` `${base}/api/:path*` ``) is not
  checked, and the Content policy row names it and what it would need if pages are served there.
- `_headers` is read as Netlify and Cloudflare Pages read it: header lines need no indent, and a path line may be an
  absolute URL (`https://example.com/*`).
- A next.config header's route is the `source` of its own entry (written before or after its `headers`), not the
  last `source` above it, so a `redirects()` entry no longer hides the policy.
- The model check asks for the onnxruntime-web version the app's runtime loads (1.30.0, or the installed runtime's
  pin), so a jsDelivr source limited to that version's folder is no longer reported as blocking it.

Fixed from the review (2026-11-14):

- At a setup step only Enter, `y` or `yes` starts it: `n` and `no` skip it, as `s` does, and any other answer is
  asked again. Before, `n` started the step (the test workflow was written, the sign-in and GitHub pages opened).
- The home runs `privacy`, `doctor` and `flake` (it said "There is no command" and named the same word), and lists
  them in `help`.
- `flake --seed` and `--no-baseline` runs that fail every time are listed as "Failed on every seed (no
  natural-order run)", with the command that adds the natural order; they no longer say "in the natural order too".
- `flake` on a Playwright without `--add-reporter` says before the run that the config's reporters are replaced,
  and how to keep them (`--reporter`).
- `flake --json` prints one JSON object on every exit: the run could not start, no such folder, a wrong number.
- `flake`'s missing-package screen and its `--help` fit the window; an app that lists `@genclass/runtime` in its
  dependencies is told to install it without `-D`.
- `--no-browser` no longer stops `init`, `connect`, `scan`, `audit`, `whoami`, `logout`, `remove` or `flake` with
  "unknown option".
- A setup that ends with a step still to do (a sign-in that failed, a step skipped) names it and its command;
  `suggest` is under "Day to day" only with Pro.
- Offline, with a saved session, the header says the account "(not checked)" instead of "not signed in".
- Under `genclass`, init's Optional and Payments blocks and its question about the account fit the window (a
  code line's `//` comment goes above it).
- Init's folded code pastes as code: it breaks only after `,` `;` `:` `=` `{` `(` `[` or `=>`, never between an arrow
  function's parameters and its `=>` (the Zustand and Redux Toolkit lines were a SyntaxError at 58 to 61 columns),
  and a line it cannot read surely is printed whole.
- `flake`'s results fit the window too (the title, the replay's heading, an interrupted run, a long list of passing
  tests); the replay command at the end stays whole, further left when it must be.
- `flake`'s title folds between its phrases: at 80 columns (also in a pipe or a CI log) it no longer leaves a lone
  "5" under "...then on seeds 1 to".
- Under `genclass`, init folds an import only around its `from` (`import { genclassEnhancer } from` above
  `"@genclass/runtime/redux";`), never inside its braces.
- `flake` keeps each test's command whole ("replay seed 2:", "run it alone:" and the others), under its label when
  both do not fit on one line; the screens for no test run, missing browsers and `GENCLASS_PLAYWRIGHT=off` fit the
  window, and an option with its value (`--cwd apps/web`, `--runs 20`) stays on one line.

## 0.3.22

- **`genclass wrapped`: your year in AI.** Finds the AI tools on this computer (23 of them, from Claude Code, Codex
  and Cursor to Ollama and Aider, plus ChatGPT and Claude data exports with `--import`), asks before reading, then
  counts tokens (input, output, reasoning, cache), conversations, messages, models, sessions, peak hours, streaks and
  tool calls, and prices them at list API prices. Duplicates are dropped and estimated figures are marked. Nothing is
  uploaded: it prints a summary card that never shows a line of your messages, keeps the year in
  `~/.genclass/wrapped` (readable by you only) and opens genclass.dev/wrapped with the year in the address fragment,
  which browsers never send. Free, no account. `--last` reopens it, `--no-quotes` keeps no lines of messages.

## 0.3.21

- **Installs `@genclass/runtime` 0.3.0 and `@genclass/mcp` 0.2.4.** 0.3.0 is the runtime's stable release (npm's
  `latest`), with the `requests.protect` path fix; the commands the setup prints no longer name `@beta`.

## 0.3.20

- **Every command works on a free account.** genclass.dev's plans moved up one tier on 2026-12-04 (billing/plans.json
  version 10): Free now has what Solo Dev had, the genclass command included. The command no longer treats "the
  command runs" as "the account pays": a Free account is never told it is on Solo Dev, its apps within Free's 3 are not
  sent to a plan page, the line after each command appears only for an app past its plan's apps, `upgrade` offers Solo
  Dev's 10 apps, suggestions show as many items as the server says, and the help and page-check lines say a free
  account has every command and the full report.

## 0.3.19

- **`genclass recordings` and `genclass heatmap` say what the problems were.** A visit's line used to end in "12
  problems"; it now lists them, the most frequent first (which JavaScript error and where, which GenClass finding,
  which element was rage-clicked), and `genclass heatmap` gains "Problems visitors ran into": each one with its page,
  the visits it happened in, how often, and the command that reads the newest such visit. Errors and findings are
  named for visits recorded with `@genclass/runtime` 0.3.0-beta.11 or later; older visits say how many of each kind.

- **Recordings, Live Watch and the heatmap, in the terminal.** `genclass recordings` lists the recorded visits,
  newest first; `genclass recording 1` (a number from that list, a visit's id, or `latest`) tells one visit as a
  story: the pages in order, what was clicked, which clicks changed nothing, rage clicks, errors, and how fast each
  page painted. `genclass live` shows who is on the site right now (Live Watch, Solo Dev). `genclass heatmap` shows
  every page's first and largest contentful paint (FCP, LCP) as the exact 75th percentile in milliseconds with a
  rating in words, the element that is usually the largest and where its time goes, the most clicked elements of one
  page (`heatmap /pricing`, `--device phone`, `--range 24h|7d|30d`), how far down views got, and what to fix, then
  hands the findings to your coding agent on a key press (`--copy`, `--print`). `--json` gives each as data, which
  is how an agent reads a visit. A terminal gets the story and the numbers, never a recording itself. They need a
  sign-in approved after genclass.dev's approval page began to list recordings: an older one is asked to sign in
  once more. They are in the help and in the home's full list (`help`).

- **The coding agent step connects your running app too.** It used to write `.mcp.json` and the skill and then ask
  you to restart and add two lines by hand, so GenClass's MCP server said "No page has connected yet". It now adds the
  dev-only lines that connect the app's dev pages to the server, right after GenClass's import in your entry file,
  with the runtime's `init --agent-link`. They are shown first and asked like the setup's other edits (`--yes` applies
  them), and `genclass remove` takes them out. The step then says only what is left: reload your agent's MCP servers,
  or start a new session. An app set up before this release, with `.mcp.json` but not the lines, sees the step again
  as "Connect your running app to the agent". Where the build has no known development check (Angular, Nuxt, Astro,
  plain HTML), the lines are printed to add.

- **An app with GenClass already in its code, but no key yet, is put in your account in one go.** GenClass's own
  starter templates (`templates/react-vite` and the others) import `@genclass/runtime/auto` themselves. On those,
  the setup's "Put this app in your account" step created the app, printed its key to add by hand, then said the app
  was not in the account yet and to run `genclass` again, which did the same: `genclass setup --yes` could not
  finish. Now the key goes into a file of its own, `genclass.config.ts` (or `.js`), imported on one line right before
  your own `import "@genclass/runtime/auto"`. The change is shown before it is made, the app is created once it is
  applied, your import is left as it is, and `remove` takes out both lines. A setup that brings GenClass in another
  way (a `GenClass.init()` call, a script tag, the Nuxt or Astro integration) still gets the key printed to add, and
  the setup now says that instead of asking you to run it again (runtime `bin/lib/init.mjs`, `login.mjs`).

- The end of the setup names the steps this folder cannot have yet, and why ("Left out here: Test workflow (no Playwright
  tests yet), GitHub App (the repository is not on GitHub)"), instead of leaving them off the screen.
- The plan step no longer says "Pro is ." when genclass.dev sends no price.

- **`fix <url>` and `scan <url>` are free, with no account.** As on the website's page check: a page's score, and its
  three worst problems in full, which `fix` hands to your coding agent with a ready prompt. The screen says how many
  more come with Pro. Signed in with Pro, every finding, as before. The home's Free list has both.
- **The installed command keeps itself current.** After a command on a terminal it asks npm, at most once a day, and
  updates itself when a newer `genclass` is out; when it cannot, it says which version is out and how to update by
  hand. Before, a copy installed by an earlier run never asked (the check sat behind a test that is always false once
  the command is installed), so everyone stayed on their first version. Never with `--json`, in CI or with
  `GENCLASS_NO_INSTALL=1`.
- **`fix` starts Claude Code and Codex with GenClass's MCP server already attached**, for that session only (their own
  `--mcp-config` and `-c mcp_servers...` flags), when the folder has none configured: the agent can replay each
  problem and prove its fix at once, with nothing installed, no restart and no file written. Cursor and Gemini CLI have
  no such flag and get the prompt alone.
- **Fix prompts work without GenClass's MCP server.** `fix` (and the dashboard's Copy prompt) now tell the agent to
  find and fix the cause in the code first, with a regression test; the MCP tools only prove the fix when the agent has
  them. Without them it skips those steps and installs nothing (a server added mid-session is only seen in the agent's
  next session), instead of spending its turn trying to set one up.

## 0.3.18

- **Pro's free trial is 7 days** (it was 3). The lines the command says before it has asked genclass.dev (the first
  screen, the sign-in step and the plan step of a signed-out setup) now say 7 days; every other line already takes
  the number from genclass.dev. A trial that is already running keeps the end date it started with.

## 0.3.17

- **`genclass onboard <code>`: the whole setup in one go, shown live on your dashboard.** Get started on
  genclass.dev gives you the command with a one-time code (good once, for ten minutes). The code is the sign-in, so
  nothing opens in the browser. The command then runs the setup with no questions, as `genclass setup --yes` does:
  it adds GenClass to the app, puts it in your account, adds the test workflow and connects your coding agent. What
  only you can do (install the GitHub App, deploy, start Pro's trial) is printed with its address. Before and after
  every step it tells genclass.dev where the setup stands, and Get started draws each step as it runs. Only the steps'
  names, states and short words are sent, never your code. A coding agent can run the command too.
- Without a code, `genclass onboard` signs in the usual way first.
- Needs the collector from the same change (`POST /api/account/onboard`, `POST /api/cli/onboard`).

## 0.3.16

- No price is written in the command any more. Before the sign-in it says the setup is free and Pro is 3 days free,
  with the prices on [genclass.dev/pricing](https://genclass.dev/pricing); once signed in it shows genclass.dev's own
  price and plan name, as before. Plans and prices can change on genclass.dev without a new release of the command.

## 0.3.15

- **Set your app up first, start Pro after.** The setup no longer asks for Pro: signing in, adding GenClass to the app,
  putting the app in your account, the test workflow, the GitHub App and the coding agent all run on an account
  without it. Pro's step comes once they are done or skipped: "Your app is set up.", then Pro's card ("Start your
  3-day free trial"), and Enter opens the checkout on Stripe as before. The suggestions after it, and every other
  command (`dashboard`, `problems`, `fix`, `ask`, `site`, `suggest`, `analytics`, `export`, ...), still come with Pro
  and show the same card when they are asked for.
- `genclass login` signs in and says, in one line, that the setup is free and the trial comes after it; the folder's
  app is offered to the account with or without Pro. No card after the sign-in.
- `genclass init`, `connect`, `apps` and `analytics on` need the sign-in, not Pro. An account without Pro sees no app
  plan page during the setup: Pro's step covers the app.
- `genclass setup --yes` without Pro does every step it can, prints the trial's checkout line, and ends with exit
  code 0. `genclass status --json` names Pro as the next step once the rest is done.
- The prompt on Free lists `setup`, and says what the setup has left before the trial.
- Needs the collector from the same change: genclass.dev answers the GitHub App step's question
  (`/api/cli/github`) for an account without Pro.

## 0.3.14

- **Setup turns visitor analytics on.** The runtime step now writes `analytics: true` next to the app's token, so an
  app set up with `genclass` counts its visitors from the first deploy and `genclass analytics` and the dashboard's
  Visitors have something to show: page views, time on a page, scroll depth, clicks per element (named from markup,
  never its text), where visits come from and the device class. No cookies; one `localStorage` entry holds the visit;
  nothing is counted on localhost, and a visitor's Global Privacy Control turns it off. The step's sentence says so,
  the change is shown before it is written, and the lines under it say what is counted, how to turn it off, and that
  where the law asks for a visitor's consent to analytics (the EU, EEA and UK) the app starts them with
  `runtime.analytics.start()` once the visitor agrees. `genclass setup --no-analytics` adds GenClass without them.
  An app set up before this release is not changed.
- **`genclass analytics on`** and **`genclass analytics off`**: the switch for this folder's app, any time. It changes
  that one option in what the setup added, shows the change first, and sends nothing. `off` (and
  `genclass init --no-analytics`) works without Pro and signed out, like every opt-out.
- `genclass analytics` and the dashboard's Visitors line say why no visit is counted: analytics are off in this app
  (with the command that turns them on), or on and waiting for the deployed site's first visitors.
- `genclass status` names `npx genclass init --analytics` for an app without GenClass: the command that does what the
  step says.

## 0.3.13

- **`genclass site <address>`**: the site check, which used to be on genclass.dev, now runs from the command only.
  genclass.dev opens your site's pages from that address, checks their links, clicks buttons, tabs and menus on each
  (never ones that sign out, delete, pay, send, save or submit), runs axe-core and reads each first screen, then the
  findings go to your coding agent as with `genclass fix`. It checks only a site you have shown is yours: the first
  time, it prints a meta tag and a file to add, and checks again on Enter. It can sign in with a test account: the
  password is typed unseen (or read from `GENCLASS_TEST_PASSWORD`), sent to genclass.dev for that check only, and
  never kept or printed. `--json`, `--print` and `--out <file>` are for a script or an agent. It comes with Pro.

## 0.3.12

- Before sign-in the command says Pro is 3 days free, then US$50 a developer a month, the price on genclass.dev.

## 0.3.11

- **Pro's price**: before sign-in the command says Pro is 3 days free, then US$50 a developer a month. After sign-in it
  prints the price genclass.dev gives, as before.
- **It installs `@genclass/runtime` 0.3.0-beta.7.** Setup still draws nothing on your pages. In an app set up by an
  older `init`, which added the dev-only overlay, the runtime step now names the file that still loads it and the
  line to delete.
- `genclass scan --hosted` (and a scan on a machine without Playwright, which uses the genclass.dev page check)
  prints the score for a free account too, as the page check's free view has since 2026-11-15; only the details
  stay Pro's.

## 0.3.10

- **`genclass fix <address>`**: the findings genclass.dev's page check made on one page, handed to your coding agent
  (Enter starts it, `c` copies the prompt, `p` prints it; `--print` and `--json` for an agent). It is step 1 of "How do
  you fix this?" under a report's score on genclass.dev/scan. The report is the page check's own (a new check when
  there is none recent, about a minute), asked with your sign-in so Pro gets all of it; the page's words reach the
  agent between markers that say they are data. Like every command it comes with Pro.

## 0.3.9

- **`genclass` opens its prompt straight away**: commands and questions, with one line on where this folder's setup
  stands. `npx genclass` does the same once the folder is set up (signed in, GenClass in the code, the app in the
  account), and walks the setup only before that. `genclass setup` walks it any time, to add or change a part.
- **The installed `genclass` stays current**: a run through npx replaces an older installed copy with its own version,
  and the installed copy asks npm once a day and updates itself (`npm install -g genclass@<version>`; a failure says
  how by hand and waits a day). After the first install, zsh is told to `rehash` if the window does not see it yet.
- **A coding agent following `status --json` finishes**: every step it can do says `npx genclass setup --yes` (it
  said `npx genclass init`, which writes nothing without a terminal, so an agent ran it again and again), and it is
  never pointed at a step `setup --yes` cannot do.
- **An app your plan already covers is done**: no third browser page right after paying, nothing to click, and
  setup never stops there. Its plan page is in `genclass plan`.
- **Free sees the Pro card once**: later commands say in one line that they come with Pro; the prompt lists what
  works on Free (upgrade, profile, plan, status); the card says the price once.
- **Fewer keys in setup**: Enter on a step is its yes, so the Vite settings and the coding agent's files are shown
  and written without a second (Y/n) (the runtime's own diff is still asked about). Suggestions in setup show the
  first in full and the rest by title, and Enter takes the first choice of the hand-off.
- **Signed out says so**: after `logout`, `genclass` says to sign in again (it said the folder was not set up), and
  the price is not quoted to someone signing in again. `plan`, `profile`, `team` and `apps` start the sign-in on a
  terminal, as the others do. `login` (in the prompt too) is the setup's own sign-in screen. A sign-in denied twice
  ends with how to sign in later.
- **`login` in a folder says what is next in genclass's words**: an app already in the account needs nothing (it
  hears which plan it is on), an app without GenClass is pointed at `setup`, which shows its change first; only an
  app with GenClass in its code and not in the account is offered `connect`. "<app> is on your Pro plan" is said
  once, when the app reaches the account, never before a view.
- One line where there were three: q at Pro's card in setup, and setup inside the prompt after the card was seen
  ("Setup goes on with Pro"); setup stopped inside the prompt says to type setup. On Free, `plan` ends with what Pro
  adds, and neither `status` nor `setup` is followed by the Free line. `events` names each kind as `problems` does.
  A long Waiting line wraps instead of being cut; a step that does not apply has no command in `status --json`.
- The prompt: `y` runs what "Did you mean" named, "show problems" is `problems`, a number no command has says so.
  `dashboard` in a web app without GenClass asks which app instead of showing another one. `fix` names each problem
  in the dashboard's words too. The git hint is one command a line.
- 58 columns: a wrong option, the sign-in's lines and `--version` (now two lines) fit; a label and a link go on two
  lines when one is too wide; setup's notes follow `COLUMNS` without a terminal.
- A team member's `plan --json` has the team's Pro as `plan` (the account's own Free is `own_plan`), with its apps,
  history and what it includes. A grant team says "set up by GenClass" everywhere, never that the owner pays.
- A sign-in that did not finish ends with how to get a new code; the sign-in step names the host it opens.

## 0.3.8

Fixes from a signed-in walk of 0.3.7 against a fresh account, a team and a grant:

- **A team's member sees the team's Pro**, a seat its owner pays for: `plan` shows the team's plan, whose team it is,
  the team's apps, its history and what it includes (and `--json` has `team_plan` and `cli.via`); `profile` and
  `team` say the same; `team invite` says invites come from the team's owner. It never says Free, or that Free is
  for one person.
- **The browser opens only for someone at a terminal**: never with `--no-browser` (`dashboard` and `apps new` lost
  it before), and never without a terminal (a coding agent, CI, a pipe): the link is printed instead.
- **Setup never ends "done" with the app outside the account.** A request after a package install (which blocks the
  command) gets a fresh connection once if the old one was closed meanwhile; if the app still could not be added,
  the runtime step says so and the setup ends with exit code 1. The advice is to run it again, not to sign in again.
- **58 columns**: `help` is laid out for the window (side by side when wide, stacked when narrow), `whoami` stacks an
  app's key and link under its name when the row does not fit, and the setup's notes wrap. A wrong option to
  `login`, `whoami` or `logout` says so in one line. The width follows `COLUMNS` when there is no terminal.
- A grant (set up by GenClass) is never told to add seats, and its app's plan page never holds up setup or `status`
  (Continue is offered once, not required). `upgrade --json` without Pro points at the checkout, not at itself;
  `profile --json` has the trial and the price; one price wording everywhere: $15 / developer / month. With
  `GENCLASS_HOST`, the lines name that host.

## 0.3.7

The genclass command comes with Pro:

- **Pro right after the sign-in.** An account without Pro (paid, in its trial, GenClass's grant, or a place in a
  paying team) sees Pro's card next, and Enter opens its checkout in the browser: 3 days free, the card asked for on
  Stripe, then $15 a developer a month. The command waits for the payment and goes on with what was asked. There is
  no Free in the terminal: Free stays on the website (one app and its totals).
- **Every command asks first**, except `login`, `logout`, `whoami`, `plan`, `upgrade`, `profile`, `status`, `remove`,
  `help` and `version`. Signed out, the sign-in comes first and Pro right after it. Without a terminal (`--yes`,
  `--json`, a coding agent) nothing is opened: one line with the checkout address, and exit code 1. genclass.dev
  answers 402 to the command's other routes for an account without Pro, and every command says the same line then.
- **Pro is for the account**, per developer, for up to 3 apps (genclass.dev's plans version 5). Free covers one
  app. `plan`, `profile` and `upgrade` show Pro's card and its trial; an app past the 3 says more apps come with
  Enterprise, by email.
- **Every new app has its plan page once.** `login`, `connect`, `init` and `apps new` open it once the app is in the
  account: Continue with Pro for an account that has it, or what the app needs. The walk has it as its own step,
  after the runtime.
- The header shows this folder's app's plan. The note under a dashboard link says what Free shows (the totals) and
  what comes with Pro.

Fixed before release, from a test report on the 0.3.7 pull request and a walk of 0.3.6 at 58 columns:

- **The telemetry opt-out works without Pro.** `npx genclass init --no-telemetry` (and `--telemetry`, to undo it) on
  an app that has GenClass changes only that option, signed out too. It no longer opens a checkout.
- **`genclass login` only signs in.** An account without Pro sees Pro's card next, and nothing is written in the
  folder. This folder's app is offered to the account (the runtime login's own question) once Pro is on.
- **The home's commands pass the gate**, like any command: the home can open before the sign-in (q at the first
  step). Skipping the sign-in skips the steps after Pro too.
- **A 4th app on Pro** says that more apps come with Enterprise, by email, with the address on its plan page. Nothing
  is opened or waited for, and the walk goes on. `upgrade` and `apps new` say the same.
- **Pro with one seat:** `team` and `team invite` say to add seats in Manage billing, not that a team needs Pro.
  `upgrade` on Pro says there is nothing to upgrade, and where seats are added.
- **Said before the sign-in:** the first screen and `--help` say that the command comes with Pro (3 days free, then
  US$15 a developer a month, card on Stripe). `--help` lists `upgrade`, `profile` and what works without Pro.
- **No v4 text:** `whoami`, the login's next steps, the dashboard help and the lines under a dashboard link no
  longer say every dashboard is free, or offer Pro to an account that has it. Signed out, `genclass dashboard` in a
  folder with an app's private link prints it again.
- **The Pro card:** a used trial is no longer promised; it says which account it is for; n, no, s and exit stop as
  q does. `plan` says when a trial ends and its first charge, shows no model runs without Pro, and shows no app
  limit for GenClass's grant. A stopped payment wait says so once.
- **For scripts and agents:** `needs_pro` has one JSON shape everywhere: `ok`, `error`, `needs_pro`, `signed_in`,
  `plan`, `price`, `trial_days`, `checkout_url`, `run`. `upgrade` without Pro ends like the gated commands (exit 1;
  `--json` gives that shape). `scan` and `audit` behind the gate exit 2 (their 1 means problems found) and name the
  free page check on genclass.dev. A command's own usage error comes before the gate.
- An app Pro covers is no longer told it "has no plan yet", and its views are not blocked on a terminal. A Free
  choice made earlier no longer answers a new plan-page wait.
- **58 columns:** a spinner's line never wraps (the stop hint goes on its own line); a command or an address is never
  broken across lines, and warnings are wrapped too; the session file is written with `~`.
- Small ones: `ask` says Pro is needed before its privacy notice; `suggest` remembers "repository only"; adding
  GenClass again after `remove` reuses the account's app of the same name (asked first; `--yes` reuses it); the
  coding-agent step shows the files it writes and asks; the welcome no longer makes a name from an email address;
  `q stop` everywhere; `status` in the home has no card; `analytics` on Free says "already counted" only when it is;
  a Pro account's `suggest` with no plan from genclass.dev (`--no-model`) shows every item; a member of a paying team
  is told a new app goes into the team's account (genclass.dev's `team_plan` and `via`).

## 0.3.6

The paid plan is Pro (it was called Team), with 3 days free:

- **Free shows the totals and one suggestion.** `problems`, `events`, `report` and `fix` say what Pro adds, its
  trial and price, and `genclass upgrade`; `dashboard` shows the headline numbers with the same box; `ask` is Pro's.
- **`genclass suggest` on Free: the first suggestion and how many more**, counting the checks, the model's own ideas
  and website designs. A Free app is shown that same plan again on later runs (with its date) until it has Pro.
- **On Pro, suggest also prints the model's ideas** (marked as not measured) **and website designs**: each one is
  inspired by a real site that fits what the company does, with a complete prompt to paste into Claude. The hand-off
  menu copies a design's prompt in one key.
- The digest sent for a plan now includes what the site says it is about (its title and description), shown before
  it is sent.
- The plan card and the Free line name the trial: 3 days free, then $15 a project a month.
- Suggest's lines fit 58 columns.

## 0.3.5

For onboarding paying customers:

- **Every app chooses its plan on a page.** Once the app is in the account, the setup opens the app's plan page in
  the browser: Team large, with its price and a Start button, and a very small "Try for free (limited)" under it.
  Free asks what is stopping them from paying first. The terminal shows the same card and waits for the choice made
  there; the setup goes on only once the app has its plan. Plans are per
  app now: Team is $15 a project a month with the whole team on it, Free covers 3 apps and 100 problems fixed live a
  month per app. A fourth app has only Team. Before, the plan was a card in the terminal only, and a setup run
  without a keyboard (`--yes`, a coding agent) chose Free without showing anything.
- **`genclass` alone works.** A run through `npx genclass` on a terminal installs the command (`npm install -g
  genclass`) and says so; `npm uninstall -g genclass` takes it out, `GENCLASS_NO_INSTALL=1` turns it off.
- **Numbered choices.** The home lists its commands with numbers (type 3 for analytics), and "Which app?" is a
  numbered list instead of commands to retype.
- **`genclass profile`**: who is signed in, each app's plan, and numbered choices to upgrade, open billing or sign
  out. **`genclass upgrade`** opens the plan page of this folder's app (`--app` for another).
- On Free, every command ends with one line: the limits and the way up (`genclass upgrade`).
- **`genclass suggest` hands the whole list to your coding agent**: after the list, one number starts Claude Code,
  Codex, Cursor or Gemini CLI in the folder with every item, or copies or prints the prompt.
- `genclass dashboard` shows the live fixes used this month, and says when an app on Free has used them all and
  GenClass only observes until the month ends.
- `genclass apps new` says when the new app needs a plan of its own, with its plan page.

## 0.3.4

From a review of every setup path after a teammate hit the 0.3.2 bug:

- **The GitHub App step is offered for every repository on GitHub.** It waited for Playwright tests, so a project
  without them (most) never saw it. The app also comments production findings on pull requests, which need no tests.
- **A hand-written setup is no longer stuck at "Put this app in your account".** Its key (`GenClass.init({ token })`,
  `GENCLASS_CONFIG`, a meta tag) was not read, so the step came back on every run even with the app in the account.
- **An app set up with `@genclass/nuxt` or `@genclass/astro` is not treated as new**, so the walk no longer adds a
  second runtime import and a second app.
- **`--yes` no longer replaces a key that is not the account's** (a teammate's): `connect` says which options name
  the app instead.
- `setup --yes --json` prints only JSON on stdout; `status --json` names `npx genclass setup --yes` where a step
  needs it, so a coding agent no longer loops on `npx genclass setup`.
- Saying no to the runtime's change no longer leads to the Vite settings; signed out, the first-page and GitHub App
  steps say why they do nothing.
- Commands now run as the screen prints them: the signed-out `dashboard` with `--all`, `--range` or `--app`;
  `connect`, `init` and `audit` typed at the home prompt (they were sent to the model as questions); the CSP advice's
  `fetch-model`; `scan` of a local address; `--app` with a long or quoted name; "which app" and "sign in again" hints
  that dropped what was typed after the command.
- `remove` run from a folder inside the app finds GenClass's other files.
- `init` and `connect` run through `genclass` add no developer overlay, name themselves `npx genclass` in their help
  and errors, and point a newer runtime at `npx genclass@latest`.

## 0.3.3

- **"Put this app in your account" works.** For an app that already has GenClass in it but is not in the signed-in
  account (set up by someone else, or before there was an account), the step ran the runtime's `connect` with
  `--in-account`, an option only `init` takes. `connect` refused it and printed its usage, and the app could never
  be put in the account from the walk. Since 0.2.0; found by a teammate on a real project. The step now passes
  `connect` only its own options: it asks which of the account's apps this is (or makes a new one), shows the change
  and writes it. A test runs both of the runtime's commands with exactly what the step passes.
- **A step that fails says so, and the walk does not offer what depends on it.** The walk used to go straight on to
  "See your first page" (asking whether the site was deployed) for an app that was not in the account, which can
  never finish. Now a failed step gets one line saying it did not finish and will be offered again, and the first
  page is only offered once the app is in the account.
- When the account's plan has no room for another app, the hint names an app it has (`connect` and pick it) instead
  of "sign in again", which hit the same limit.

## 0.3.2

From the first run of 0.3.1 against production with a real account:

- **An answer from `genclass ask` shows no Markdown marks.** The model writes page names as `` `/checkout` ``; the
  backticks were printed as they were. Code is now cyan and bold is bold, with the marks taken out.
- **`genclass team` says "1 person"**, not "1 people", on a plan with no seat count.
- **`genclass apps` points at the app worth looking at:** this folder's, else the one that heard from its site last,
  instead of the first by name (which was an empty test app).

## 0.3.1

- **`genclass login` renews a sign-in that 0.3.0 asks to renew.** A sign-in approved before 0.3.0 can show
  dashboards but not the plan, alerts, stored events or questions, and the command says "run npx genclass login
  once". `login` only looked at whether the sign-in could show dashboards, so for such a sign-in it answered
  "already signed in", which was a dead end for anyone not at a prompt that signs in on Enter. It now asks the
  server the newest thing a terminal is approved for, and signs in again when the answer is "sign in again". Found
  the first time 0.3.0 met a real older sign-in in production.

## 0.3.0

The command becomes the whole product in a terminal. Until now it set GenClass up and ended; what the dashboard
shows, and everything an account can do, needed the browser.

- **It stays open.** When the walk is done, or left with `q`, the command asks what next: type a command
  (`problems`, `analytics`, `fix`, ...) or a sentence, which is a question about your app. `q` leaves. Inside it a
  view is not headed again by the card. A command typed whole, as a screen printed it (`npx genclass fix`), works
  there too.
- **Just `genclass`.** `npx genclass` runs without installing, so `genclass` alone was "command not found". The
  first time the home opens, the command offers to install itself (`npm install -g genclass`, shown first, asked
  once, never in CI or with `--yes`). Once `genclass` is on the PATH every screen says `genclass` instead of
  `npx genclass`.
- **Every part of the dashboard.** `problems` (by kind, by page, each kind on each page, the measured visual
  checks, what GenClass stopped on the visitor's screen, the change on the period before), `analytics` (visits,
  page views, time on a page, pages, sources and campaigns, devices, browsers, systems, countries, new and
  returning, clicks, rage clicks and dead clicks, paths, entry and exit pages, funnels; one part in full with
  `analytics pages` and so on), `events` (the latest 50 as stored, with mode and trigger under `--all`), `health`
  (model loads, where it ran, decision time, what was not checked, load errors, the visual checks' coverage, runtime
  versions; `--all` adds every breakdown), `report` (the dashboard's Copy as Markdown), `export` (every stored
  event as JSON Lines or CSV, page by page into one file). All of them fit a 58-column window, take `--range`,
  `--app`, `--all` and `--json`, and follow the plan's rules like the browser does.
- **`fix`: the problems, handed to your coding agent.** The list, a pick (a number, a kind, or all), and Enter starts
  Claude Code, Codex, Cursor's agent or Gemini CLI in the project with the dashboard's own prompt for it: what, where,
  the usual fix, and the steps that reproduce it and prove the fix with GenClass's MCP server. `c` copies, `p`
  prints, `--print` prints and nothing else. GenClass changes no code and starts nothing without a key press.
- **`ask`: talk to it.** A question in plain words is answered by genclass.dev's model from the app's dashboard
  numbers; a follow-up carries the turn before it. Only the question leaves the machine; the first time, the command
  says what goes to the model and waits for Enter. It shares a plan's daily model runs with `suggest`.
- **The account's side.** `connections` (where alerts go: Slack, Sentry, PostHog, Datadog, a webhook; add, test,
  turn off, remove, with what is typed never shown; plus the GitHub App, the coding agent and the private link),
  `agent` (how the agent is connected here and what it did with the findings) and `agent link` (gives the agent the
  live site's numbers, in your own agent settings, not in the repository), `funnels` (add and remove), `apps`
  (list, new), `plan` (limits, what is used, what the plan leaves out, and Enter to start the paid plan), `team`
  (who is on it, an invite link).
- **A plan is chosen at the start of the setup.** For an account on Free the step after the sign-in shows the paid
  plan, large, with its price and what it adds; Enter opens its checkout in the browser (one click less: the page
  goes straight to Stripe), `f` is "Try free for now (limited)". Asked once per project.
- **What a terminal may do is listed where it is approved.** The sign-in page now lists it line by line, and what
  it never can: change how you sign in, pay, remove people, delete an app or the account. A sign-in from before
  this version was approved for less: the first command that needs more says so and signs in again on Enter.
- Notes and lists no longer run two columns past a 58-column window; a share of almost all is no longer rounded up
  to "100%"; two apps with the same name can be told apart (`--app <id>`).

## 0.2.4

- **A repository that was renamed on GitHub is found under its new name.** A checkout cloned before a rename still
  carries the old name in its remote, and genclass.dev knows the repository by the current one, so the GitHub App
  step said "not on acme/shop-old yet" for an app that was installed and reviewing. When the server answers "not
  installed", the command asks github.com where the old address leads now (one HEAD request, public repositories
  only) and asks again under that name. The step's details say the new name and the line that updates the remote.
  Found on GenClass's own repository the first time the step was run against GitHub.

## 0.2.3

From using the command on a real site the morning after 0.2.2, and from watching its owner use it:

- **A new first screen.** On a terminal the command opens with a welcome card: its name and version in the border,
  "Welcome back, Ada!" (or, signed out, what GenClass does in two lines), GenClass's logo as pixel art (the green
  arrow over the top, the red arrow underneath, in the logo's own two greens and two reds), and three quiet lines for
  the app, the account and the folder. It fits a 58-column window, where the old block-letter wordmark never showed.
  What comes next stands beside a green bar, and the question is one line under a rule: `❯ Enter to continue · d
  every part · s skip · q stop`. Piped output and `--json` are as plain as before.
- **An app on Vite 7 or earlier builds again.** Found by installing into a fresh Vite 7 app and running its
  build: `vite build` failed with `Invalid value "iife" for option "worker.format"` once GenClass was in it, because
  Vite before 8 bundles a worker as one classic script and the model's worker cannot be one. Every app in GenClass's
  own repository is on Vite 8, so this was never seen. The runtime step now shows and writes the two settings such
  an app needs (`worker: { format: "es" }` for the build, `optimizeDeps: { exclude: ["@genclass/runtime"] }` so the
  dev server runs the model in a worker instead of on the page's thread), as the first keys of your Vite config,
  with its own marker. An app that already has GenClass gets "Add two Vite settings" as its next step. A config it
  cannot edit without guessing (a function, one that sets `worker` itself, an app with workers of its own) is left
  alone and gets the two lines to add by hand. `remove` takes them out. Vite 8 needs nothing and gets nothing.
- **`npx genclass dashboard`, after seeing it on a real account:** the list is largest first whatever order the
  server sends, and leads with what happened in plain words ("old data replaced newer data", then the page) instead
  of the kind's name and a cut-off explanation; `--all` adds the kind's own name. The first number is "Page loads",
  the dashboard page's own word (it said "Visits watched" next to a different "visits" under Visitors). The chart of
  problems has a line of its own and folds a long period to the window. Long lines fold; nothing ends in "…".
- **`npx genclass remove` takes out everything GenClass put in the project.** After the runtime (the import, the
  config file, the package) it lists what the other steps wrote and removes it on one more yes: GenClass's entry
  in `.mcp.json` (your other servers stay; the file goes only when that entry was all it held), the skill (only
  while it still carries its marker), the pull-request workflow (only while it is exactly the file this command
  wrote) and `.genclass/`, where the coding agent's tools keep what they recorded. What you made your own is kept
  and named. Your app stays in your account.
- **From walking the whole setup as a new user, twice, on a real terminal at 80 and 58 columns:**
  - A sign-in that did not finish (the code expired, the browser said no) is offered once more instead of the walk
    moving on without an account.
  - The sign-in step says where a new person's account comes from ("New here? Your free account is made there").
  - Nothing runs past a narrow window any more: the runtime step's lines, the suggestions (a long evidence line
    wraps instead of ending in "…"), the list of steps, the day-to-day commands. A command or an address is never
    split across two lines.
  - Suggestions no longer list the internal names of checks that need your site ("Not checked (20): https,
    www-joined, ..."); it says how many there are and how to get them.
- **Every command it names is one you can run.** The screens said `genclass suggest`, which is "command not found"
  for anyone who started with `npx genclass` and has nothing installed. They now say `npx genclass suggest`, in the
  views, the help and the `run` fields of `--json`. The help says how to get the short name
  (`npm install -g genclass`).
- **A folder that is not a web app is no longer a dead end.** In a monorepo's root, or the folder above the app, the
  command lists the web apps it finds below (three folders deep, eight named) with the command for each, and on a
  terminal it asks which one and carries on there. `status --json` carries the list as `app.below`.
- A mistyped command names the nearest one: `genclass dashbord` says "Did you mean npx genclass dashboard?".
- **`genclass login` signs in again when it has to.** With a sign-in from before the command could show dashboards,
  `genclass dashboard` said "run genclass login" and `genclass login` answered "already signed in". It now says what
  is missing and asks for one more approval in the browser.
- **`genclass scan --local` works.** The command carries no copy of the runtime, so it uses the one installed in the
  project (`node_modules/@genclass/runtime`, in this folder or one above it). When there is none it says what to
  install, instead of naming a build step of GenClass's own repository.
- **`genclass scan` waits for a scan of the same page that is already running** (someone else's, or yours a moment
  ago) and prints that scan's report, instead of stopping with "try again in 20 s".
- **A normal page is not told its check "could not finish".** A page with no search box and no form gives the race
  probe nothing to try; that row now reads "nothing to try on this page" and does not count as a part that failed.
- **A page check that could not finish says so next to the score.** On a heavy page the hosted check runs out of
  time, and the report read "Score 83/100" with five of eight parts not measured further down. It now reads
  "Score 83/100 over 3 of 8 parts", says which parts the score covers and why, and gives the command that runs the
  visual checks on your computer with no time limit. With nothing measured it is one sentence, not a table of dashes.
- The page check's help and messages say `genclass scan`, not `genclass-runtime scan`, the help says where the
  check runs by default (on genclass.dev), and the full report's link is on genclass.dev.
- The npm page links to the command's guide, genclass.dev/docs/cli.

## 0.2.2

From a walk through the whole setup as a new user, against a local copy of genclass.dev:

- **The runtime step is short.** Inside the walk, adding GenClass prints four lines before the change (the project,
  what is added and in which mode, the anonymous diagnostics with their switch and the link to what is sent, where
  the app goes) instead of a dozen rows, and three lines after it (`init --brief`). The change itself is still shown
  in full before it is written.
- **No wait holds you.** Enter stops waiting for the browser sign-in, for GitHub's answer and for the first page;
  the step is then skipped for this run and the walk goes on.
- **The coding agent step also writes the skill**, `.claude/skills/genclass/SKILL.md`: the procedure the agent
  follows with GenClass's tools, as `npx @genclass/mcp init` writes it (same marker; a file you made your own is
  kept). The step ends with what to say to the agent next.
- **A genclass.dev with no GitHub App** (a collector you host yourself): the GitHub App step does not apply,
  instead of waiting 90 seconds for an answer that cannot come.
- **The sign-in page names what you ran.** The command names itself `genclass <version>`, so the approval page
  shows that and says `npx genclass` (it showed the runtime package's name and login command).
- Files the setup writes say `npx genclass` and `npx genclass remove` in their comment, and a note about a mostly
  static site names `npx genclass scan`.
- Suggestions: when the only workflow is GenClass's own, the check about tests on pull requests says that GenClass's
  run is separate and never blocks a merge, instead of "genclass.yml runs no tests".

## 0.2.1

- **Nothing is drawn on a page.** The runtime step adds GenClass without the developer overlay (`init
  --no-devtools`), so an app set up by this command shows its own layout and nothing of GenClass's, on localhost as
  on the deployed site. What GenClass finds goes to the browser console, the dashboard and `genclass dashboard`.
  (On a deployed site nothing was ever drawn; the overlay appeared only on localhost.) An app set up by 0.2.0 or
  earlier keeps its dev-only overlay line until it is removed by hand or with `genclass remove` and a new setup.

## 0.2.0

- **`genclass dashboard` shows the app in the terminal**: problems found on the live site by kind and page, measured
  visual checks, what was handled, visitors, what the coding agent did with the findings, what the GitHub App is
  doing and what the last suggestions run left. `--range 24h|7d|30d`, `--all`, `--app <name>`, `--open`, `--json`.
  The numbers are the browser dashboard's, from a new route (`GET /api/cli/app`) with the same plan rules. The
  sign-in page now says the command can show them; a sign-in approved before that is asked to sign in once more
  instead of gaining it silently. Signed out, the command still prints an app's private dashboard link.
- **A short view.** The first screen is three or four lines: what is done, what is next, what waits on something
  outside this machine, what comes later. `d` (or `genclass status --all`) shows every part with what is known about
  it and a fuller explanation, and `d` again folds it back.
- **Every part of GenClass is a step**: account, runtime, dashboard, test workflow, GitHub App, coding agent,
  suggestions. The workflow file and the GitHub App were one step and are now two, in that order.
- **One Enter per step.** Enter is the yes for what the step's sentence says it writes, so the workflow file and the
  agent configuration are written without a second question, and an app added after signing in goes into the
  account without being asked again (`init --in-account`). The diff of the runtime's change is still shown first.
- **The GitHub App connects by itself as far as it can.** The step asks genclass.dev what GitHub says; with no
  answer it opens Continue with GitHub and waits, and when the app is not on the repository it opens GitHub's
  install page and waits until it is. Without a terminal it prints the two links.
- **An opening wordmark**, GENCLASS in block letters, on a terminal that is wide enough and has the characters.
  Never in piped output or `--json`.
- `status --json`: step ids are now `account`, `runtime`, `dashboard`, `workflow`, `github-app`, `agent`,
  `suggestions` (were `first-page` and `pull-requests`), and each step has a short `title`.

## 0.1.1

- **Fixed: the guided setup ended at the suggestions step's address question.** A question asked right after another
  one (with nothing in between that waits) had its input paused when the earlier question's reader closed, and the
  command ended at the prompt. Each question now waits for the one before it to have closed
  (`packages/runtime/bin/lib/ui.mjs` `ask`). Found on the first real run of 0.1.0.
- The README no longer says the package is not on npm.

## 0.1.0

The first version: one command for everything GenClass sets up.

- **`genclass`** shows where a project stands in six steps (signed in, GenClass in the app, first page seen, pull
  requests checked, coding agent connected, suggestions) and, on a terminal, walks the next one. Each step is read
  from what is on disk and what genclass.dev answers, so a run continues where the last one stopped.
- **`genclass setup --yes`** and **`genclass status --json`** are the same walk for a coding agent: nothing is asked,
  and what only a person can do (approve the sign-in, install the GitHub App) is printed with its link.
- **`genclass suggest [url]`** measures the repository and the live site against a catalog of checks (launch, search,
  AI assistants, payments, safety, quality, email) and prints what failed, most important first, each with its
  evidence, what to do and a prompt for a coding agent. Signed in, genclass.dev orders the list for the app and
  words the reasons; it is sent the failed checks and five things about the app, never code, and the command shows
  that before the first send.
- `login`, `logout`, `whoami`, `connect`, `dashboard`, `init`, `remove` and `scan` are the commands of
  `@genclass/runtime`'s own CLI, unchanged.
- One file with no dependencies. It installs `@genclass/runtime` and `@genclass/mcp` at the versions it was built
  with.
