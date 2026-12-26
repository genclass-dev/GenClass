# Changelog

Changes to `@genclass/playwright`, the Playwright reporter for
[`@genclass/runtime`](https://www.npmjs.com/package/@genclass/runtime) race files.

## Unreleased

- **A run that could not check anything no longer reads as clean.** It ended as "Nothing flagged" and "0 signatures in
  0 tests", with at most a note in a folded list. Now every page a test goes through counts, not only its last one,
  and the report counts apart, with why, the tests that were *not checked*, the tests that were *not checked in full*
  (one of their pages was not, or something on a page was out of GenClass's sight), and the tests that opened no page
  GenClass could run on (they only fill a blank page, turn JavaScript off, fail before their first page): `**Nothing
  flagged** in 38 tests · 1 test not checked`, or `**No test could be checked**`. The command
  `genclass-playwright-run` says the same in its own words: `Not checked: 2 of 80 files (1 test, in all its seeds)`,
  or `... but no test could be checked.` What could not be checked never changes an exit code. The README has a
  section on it, with what helps: [What could not be checked](./README.md#what-could-not-be-checked).
- **GenClass records where it could not before.** Its recorder was a second file that the page had to fetch. A
  Content-Security-Policy with nonces only, a route of the test that answers every request, or a test that ends right
  after its page loads (40 of 40 runs of `goto(..., { waitUntil: "commit" })` and nothing else) kept it out, and nothing
  was recorded there. It is now part of the script that starts GenClass, and the page fetches nothing.
- With `genclass-playwright-run`, a window the app opens on a page of its own (`window.open`, a link with a target) is
  recorded. GenClass was only on the blank page that such a window shows first.
- **An app that starts GenClass itself from npm** (`import "@genclass/runtime/auto"`) hid which response wrote React's
  state from the fixture's runtime, so a stale response over newer React state was not reported there. The fix is in
  the runtime (the release after 0.3.5); with an older one the race file and the report now say that the test was not
  checked in full, and what to update.
- **`genclass-playwright-run` stops when the runtime it found is older than 0.3.0-beta.1** (exit code 2, nothing is
  run, and the message names the version, the directory and what to install), like the fixture. It ran the suite,
  recorded nothing, and said "0 signatures in 0 tests".
- **`GENCLASS_CHAOS` with a value that is not on or off keeps chaos on**, the command's default, and says so. It turned
  chaos off.
- Chaos that was on and held no request in the whole run is said once, in the report and by the command. A service
  worker in control of a page is a note of its own: GenClass runs and records on such a page, and only the requests the
  worker answers escape the chaos.
- `genclass-playwright-run` hands the text of `--grep` and `--grep-invert` to Playwright whatever it looks like. A
  title that begins like one of the command's own options (`-can remove an item`) was read as that option.
- What the command prints of a test's title, an operation or a page's message is on one line, without control
  characters or marks that turn the text's direction. A mode in a race file that is none is shown in the report as code,
  cut to 40 characters, a model's state to 300.
- The race file says on how many page loads GenClass recorded (`fixture.recorded`) and how many of the requests chaos
  held came from an iframe (`fixture.framed`), and `fixture.agent` has more words for why a page was not recorded in
  full. The format is still `genclass-races/1`: a reader that does not know the fields ignores them, and files without
  them are read as before, by the page the test ended on.
- React whose DevTools hook the app switched off in its production build, and a page whose scripts keep what GenClass
  recorded from being passed on, are said too: not checked in full.
- Tests that share one page work with the fixture's `install`: what the page records goes to the test that runs.
- `buildSummary` returns `notChecked` and `chaosIdle` for the run, and `coverage`, `checkedSeeds`, `none`, `part`,
  `noPage`, `framed` and `serviceWorker` for each test. A test's `seeds` are those it opened a page with.
  `renderMarkdown` needs them, so give it a summary from the same version.
- The report is the same as before, byte for byte, when every test was checked, chaos held at least one request, and
  no service worker or iframe was involved.

## 0.1.1 (2026-12-23)

- **Every command we print names the package it comes from**: `npx -p @genclass/playwright genclass-playwright-report`
  and `npx -p @genclass/playwright genclass-playwright-run`, in the shortened report's footer, the README, the
  commands' own usage and the message for a missing runtime. Write them this way in scripts and workflows copied from
  an earlier version too. A copy installed in the project answers as before, without the network, and every argument
  still reaches the command. A global copy is no longer used, nor one in a parent folder outside an npm workspace
  (the root of a pnpm workspace, seen from one of its packages): npx fetches this package there.
  `pnpm exec genclass-playwright-run` uses the workspace's copy. In a project that has neither package,
  `genclass-playwright-run` takes `-p @genclass/runtime` too.
- The install lines and messages say `@genclass/runtime` where they said `@genclass/runtime@beta`. In a project that
  still has 0.2.x, run `npm install @genclass/runtime@latest` first: the plain name can leave that 0.2.x in place.
- The npm description says "the GenClass runtime" and leaves out the implementation details, and `package.json`
  names the author, GenClass, Inc.
- The package's `homepage` is https://genclass.dev/github (the GitHub App page, which reads this package's race
  files), so npm links to GenClass's site instead of a folder on GitHub.

## 0.1.0 (2026-11-10)

The first version on npm: the fixture, the reporter, and the same without editing a suite (the command
`genclass-playwright-run` and the entry `@genclass/playwright/register`).

- **A suite nobody edits** (`genclass-playwright-run`, `@genclass/playwright/register`): GenClass on an existing
  Playwright suite with no change to its test files or its `playwright.config`. The command finds the project's own
  Playwright and its config the way Playwright does (`--config` / `-c`, else `playwright.config.ts`, `.js`, `.mts`,
  `.mjs`, `.cts`, `.cjs` in the working directory), writes a config next to it that imports the register entry by
  file URL and then hands Playwright the user's config unchanged (imported or required as Playwright would have
  loaded it), runs `playwright test` on it with every other argument passed through, and removes the file when the
  run ends, also on failure and on SIGINT. Defaults for a first run: chaos on, `--repeat-each 2` unless one is
  given, race files in `test-results/genclass` under the working directory whatever the config's `outputDir`
  (an earlier run's race files there are removed first). It prints where the race files are and what they hold;
  its exit code is Playwright's (2 when Playwright could not be started).
- **The register entry** wraps, in a Playwright worker and through the prototypes of public objects only,
  `browserType.launch`, `launchPersistentContext`, `connect`, `connectOverCDP`, `browser.newContext`, `browser.close`
  and `browserContext.close`. A browser context a test makes gets what the fixture gives a page (the runtime before
  the app's first script, observe mode, telemetry off; the seeded chaos when it is on), at the level of the context,
  so `context.newPage()` pages and popups are covered. The test comes from the project's own `test.info()` (the copy
  of Playwright that runs the worker; never a second one). Before a context closes, its pages are asked and one
  `genclass-races/1` file per test, seed and retry is written, with the fixture's names, fields and `location`;
  several pages or contexts of one test are merged into the one file. A wrapped call keeps its result, its error and
  its API name in Playwright's messages; the entry never throws into a run: a failure is one remembered line and a
  context without GenClass.
- **A context is one test's, or it is left alone.** A context made when no test is running is left as Playwright
  made it, and so is one made while a `beforeAll` or `afterAll` hook runs: the tests of the describe share it. (Which
  hook is running is the one thing the entry reads from outside Playwright's public API,
  `testInfo._currentHookType()`, by shape; where it is missing, the next rule alone applies.) A context counts for
  the test that was running when it was made, and only while that test runs: what its pages hand over at any other
  time is dropped and its requests are no longer held, so a context kept for later tests (a variable, a
  worker-scoped fixture) or left open puts nothing into another test's file. Such a context is not asked at its
  close; its own test's file is written with what it handed over while the test ran, when the next test makes its
  first context, when the context or its browser closes, or when the worker exits. One line in the summary says so.
- **The pages of a context share one binding**, `__genclassPlaywrightContext` (`context.exposeBinding`): a name of
  its own, because Playwright refuses a page-level function whose name the context already has (the fixture's is
  `__genclassPlaywright`). Each page counts with the agent state it reported last, as the fixture's one page does:
  a page whose agent entry did not connect is in the file even when it was closed before the context or another page
  reported after it, and a page whose runtime did not start does not take away the mode of one whose did.
- **Where the register entry starts.** Under the command, in every Playwright worker. Preloaded with
  `NODE_OPTIONS="--import <path to dist/register.js>"` it works the same way without the command. A worker is a
  child process with a channel to its parent, started by Playwright from its own package, with `TEST_WORKER_INDEX`
  set; in any other process (Playwright's runner, a web server, a build tool, a helper a test forks) the import does
  nothing and Playwright is not loaded.
- **Options from the environment** for that mode: `GENCLASS_CHAOS`, `GENCLASS_SEED`, `GENCLASS_CHAOS_DELAY_MS`,
  `GENCLASS_CHAOS_REORDER`, `GENCLASS_CHAOS_MATCH`, `GENCLASS_OUT_DIR`, `GENCLASS_MODEL`, `GENCLASS_MODEL_URL`,
  `GENCLASS_RUNTIME_DIR`, and the off switch `GENCLASS_PLAYWRIGHT=off`. A value that cannot be read becomes its
  default and one line in the summary.
- **A workflow to copy**, `docs/github-app/workflows/genclass.yml`: on pull requests, `contents: read`, one job that
  is allowed to fail; it installs the project's dependencies with the package manager its lockfile names (from the
  repository root when the working directory has no lockfile, as in a workspace), installs this package and
  `@genclass/runtime@beta` outside the project (the lockfile is untouched, and Playwright stays the project's only
  copy), runs the command and uploads the race files as `genclass-races`. With chaos on, the app's API calls are held
  for a seeded time, so a suite that passes normally can fail there: that is why the job is separate and
  non-blocking.
- **The fixture next to the register entry**: the fixture leaves a page alone when the register entry already covers
  its browser context in the same process (nothing is installed twice; that test runs on the environment's
  options). What a run is (options, names, the file) is one module, `session.ts`, which both entries use.
- **Checked** for the mode without edits: unit tests on fakes of Playwright's objects; real Playwright runs without
  a browser, through the command (with a config Playwright imports and one it requires), preloaded, switched off,
  and interrupted with SIGINT in the middle of a test; a real process forked the way a test forks a helper, in which
  the preloaded entry does nothing; a spec run on the installed Playwright that holds what the entry needs from it
  to tell whose a context is (`test/hook-smoke`); and, in the workflow's Chromium job, the search page of the
  fixture's end-to-end check under a suite that imports only `@playwright/test` (`test/e2e-unmodified`). That last
  one has not run yet: its numbers are added when it has.
- `package.json`: `exports["./register"]`, the `genclass-playwright-run` command, and `sideEffects` names
  `dist/register.js` (importing it is what starts it).
- **A web address in the files' text is not a link in the report**: `://` and `www.` get a zero-width space, like `#`
  and `@` before them, so GitHub links no address from a test name or an evidence line and leaves no "mentioned this"
  on another repository's issue. Operations stay as written, in code spans.
- **The format has limits** (`RACES_LIMITS`): the validator refuses a file with more than 200 signatures, or with a
  string over its length (1,000 characters for `test`, 2,000 for `evidence`, 600 for any other), like any other bad
  field.
- **A signature lists at most 64 seeds** (`RACES_LIMITS.seeds`): the validator refuses a file over it, on the count alone.
- **The fixture writes within them**, and keeps a file to 64 KB: it cuts a longer string (it then ends with `…`), and
  of a test with more signatures than fit it writes the most confident and puts the number left out in a new optional
  field, `dropped`. The report says under that test that its list is not complete.
- **A `location` the validator would refuse is left out by the fixture** (a path over 400 characters, or with a
  backslash or a control character in a name): the file is written without it and validates.
- **Where the test is declared**: the fixture writes an optional `location` (`{ file, line }`) into each race file,
  the test file's path relative to the repository root (`GITHUB_WORKSPACE` on GitHub Actions, else the Playwright
  config's directory) and the line Playwright gives for the test. It is left out when there is no line or the file is
  outside that directory, and a `location` that is not a relative path with a line from 1 rejects the file like any
  other bad field. The report does not use it: it is for genclass-dev[bot], the GitHub App
  (`docs/github-app/README.md`), which reads the uploaded race files and comments on the test's line when the pull
  request's diff shows it. `locationOf` and the `RacesLocation` type are exported with the fixture.
- **The fixture**, `@genclass/playwright/fixture`: Playwright's `test` (`test.extend`) and `expect`, with a
  `genclass` option (`use: { genclass: {...} }`). On every `page` it puts `@genclass/runtime`'s script-tag build
  before the app's first script, in observe mode with telemetry off, the visual checks and the devtools off, and
  serves the runtime's `dist/` from the installed package (or `runtimeDir`) on the page's origin at `/__genclass__/`
  with `page.route`, never from a CDN. The model is skipped by default (`model: "skip"`: no 13 MB download) and the
  file carries the runtime's witnesses, computed without the model through the agent entry connected with every
  hold off (`overwrote-newer`, `identical-in-flight`); `model: "load"` adds the model's detections with their
  confidence (the model's diagnosis probability, from the runtime's `decide` event). At the end of each test it
  writes one `genclass-races/1` file to `genclass` in the project's outputDir (test-results/genclass, emptied by
  Playwright at each run; or `outDir`), named after the test, its id, its seed and, for a retry, the attempt, with
  the seed, the chaos settings and a `fixture` record (the model option, whether the agent entry connected, how many
  requests chaos held, whether a service worker controlled the page, a mode switch it overrode). A test skipped in
  its body writes nothing. The runtime is held to observe: a URL or localStorage switch that raised the mode is set
  back. The agent link gets a stand-in fetch for its own address, so the fixture adds no console error, failed
  request or CSP report to the page. `enabled: false` makes it inert. Peer dependencies only (`@playwright/test`,
  `@genclass/runtime`, both optional: the reporter needs neither); `typesVersions` for `moduleResolution: node`;
  `engines` `^20.19.0 || >=22.12.0` (CommonJS test projects load the ESM-only fixture with require).
- **Seeded chaos** (`chaos: { seed, delayMs, reorder, match }`): with `page.route` each matched request is held for a
  latency derived from the seed and the request's key (method, path, occurrence, assigned when the page sends it),
  then passed on with `route.fallback()`, so it still reaches the test's own routes (`context.route`,
  `routeFromHAR`) and the browser's network stack, with redirects, cookies, CORS and streaming as they are, and a run
  repeats exactly. `reorder: false` sends matched requests in their order, at least 30 ms apart (latency only). Only
  fetch and XHR requests inside `match` (default: same-origin `/api*` or an Accept header asking for JSON, decided
  from the request); never the runtime's own files, documents, scripts or anything outside the filter. Off unless
  given. With `repeatEach`, the repeat index is added to the seed, so two repeats give the report its two seeds.
- **Witnesses in the report**: signatures with trigger `witness` get their own group (shown only when there are
  any), no confidence on the line (a fact that happened, not a probability) and a footer sentence saying what they
  are; they are never counted as duplicate submits or stale responses. Files with a `fixture` record get notes
  for runs the fixture could not check (no witnesses recorded, a service worker in control) and for chaos that held
  no request; a `model: "skip"` file gets no model note. Files without a `fixture` record are reported as before.
- **Measured** (`test/e2e`, run by the workflow in Chromium; six runs of five seeds): on the MCP e2e search page
  (its store on the fixture's runtime through the script-tag mapping) with latency 0 to 600 ms and reordering, the
  buggy page gets `witness:overwrote-newer` on `GET /api/search` in 30 of 30 seeds, the same page with latency only
  in 0 of 30, and the fixed page in 0 of 30; no other signature, console error or failed request anywhere. With
  `model: "load"` (one run by hand, two seeds, before chaos moved to requests) the model loaded through the
  fixture's path and gave no likely detection on that page (`stale` at 0.64 in one seed, below the 0.90 report
  gate; nothing in the other), while the witness was recorded in both.
- First version of the reader side: `@genclass/playwright/reporter` (a Playwright reporter by shape: reads
  `test-results/genclass/*.json` in the `genclass-races/1` format at the end of the run, writes and prints
  `genclass-report.md`), `@genclass/playwright/summarize` (the pure files-to-markdown function, with
  `buildSummary`, `renderMarkdown`, `parseRaces` and `validateRaces`), and the `genclass-playwright-report` command
  for sharded runs. Groups by test and by signature, marks signatures flagged in 2 or more seeds as reproducible,
  lists files that fail validation with the reason, and says nothing about interventions. No runtime dependencies.
- Playwright can load the reporter by name: every export has a `default` condition next to `import`, because
  Playwright resolves a reporter id with CommonJS `require.resolve`, which does not match `import` (before this,
  `reporter: [["@genclass/playwright/reporter"]]` stopped the run with `ERR_PACKAGE_PATH_NOT_EXPORTED`). CI now runs
  a real Playwright run (no browser) that loads it this way.
- `printsToStdio()` is false, so listed alone the reporter no longer stops Playwright from adding its line/dot
  reporter.
- Safe to post on GitHub: `#` before a digit, `GH-` before a digit and `@` before a name get a zero-width space
  (U+200B), so the runtime's request ids (`#15`) do not link the repository's issues and Playwright tags (`@smoke`)
  mention no one. Mode values are escaped like other text from the files.
- `maxChars` (reporter and summariser option, `--max-chars` for the command; default 60000, `0` for no limit) keeps
  the report within one GitHub comment, leaving out list entries, then the least important signatures of each test,
  then whole tests, with a note saying what was left out; the counts include everything.
- The "model was not ready" note is only for files that flagged nothing, and no longer says those runs could not
  flag anything (a file can carry detections with state `unloaded`).
- Docs: the README opens with what the package is and links `@genclass/runtime` on npm; the config example imports
  `defineConfig`; the measured double-submit list names all 14 data layers and the runtime build the matrix ran;
  the privacy note gives the versions that send diagnostics from local hosts (`0.1.0-beta.3` to `0.2.1`); links
  outside the package are absolute, so they work on npm. `homepage` points at the README.
