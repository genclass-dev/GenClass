# Changelog

## Unreleased

- **`genclass symbols`: crashes of an iPhone, iPad, Mac or Apple TV app show the function, file and line.** It reads
  the newest Xcode archive, or the build you name, with Xcode's own tools and sends its line numbers, never your
  source. In a release build it also finds why the app stopped ("Index out of range"), which is nowhere in the app
  itself. From CI with `GENCLASS_SECRET_KEY`, as `sourcemaps upload`.
- **`genclass symbols` for Android apps too.** It finds every release build Gradle left in the project and sends the
  names R8 replaced, on any computer. A crash then shows `Clinic.saveCard`, `Clinic.kt` and the line instead of
  `b9.run`, also where R8 wrote one function into another or took a class apart. A 21 MB `mapping.txt` becomes 0.9 MB.
  In a very large app the functions of libraries are named without their lines, never with a wrong one.
- **Errors, traces, logs and monitors in the terminal.** What an app reports with GenClass's own packages (the
  runtime with `monitor: true`, `@genclass/node`, the Python package), as the dashboard shows it:
  - `genclass issues` lists the errors grouped into issues, the most affected first (`--all`, `--resolved`,
    `--ignored`). `genclass issue 1` (a number from that list, an id, or its start) shows one: its stack with the
    library frames folded, the source lines once source maps are uploaded, what happened before it and its trace.
    On a plan with fix prompts it hands the error to your coding agent with a prompt (Enter, `c` copies, `p` prints;
    `--print`, `--copy`, `--agent <name>`); on other plans it shows the issue and names the plan that has the prompt.
    GenClass changes no code.
  - `genclass resolve <id>` (`--release <name>`: the release with the fix), `ignore <id>` and `reopen <id>` set an
    issue's status.
  - `genclass traces` (`--slow`: 1 s or longer, `--errors`) and `genclass trace <id>`, a trace as a waterfall with its
    measured checks.
  - `genclass speed`: Web Vitals per page with their causes, the slowest routes, what got slower with a release
    (`--range 24h|7d|30d|90d|180d|1y`, `--device phone|tablet|desktop`).
  - `genclass logs [words]`: log lines, newest first; words search them, `--level warn` keeps warn and above. A
    search or a level reads windows of the newest lines (up to 10,000 lines each, four at most); when none match and
    older lines remain, it says so and points to the browser.
  - `genclass monitors`: scheduled jobs and uptime checks; `monitors add <https address> --every 5` (1 to 60
    minutes) checks a page on a host the app reported from, `monitors remove <name>` removes one.
  - `genclass releases`: each release's sessions, crash-free rate (from 20 sessions on) and share of the last day.
  - `genclass sourcemaps`: the uploaded maps; `sourcemaps upload <dir> --release <name>` sends each `.map` file
    (never printed), `sourcemaps delete <id>` deletes one. From CI, `GENCLASS_SECRET_KEY` (the app's secret key,
    never its `gc_` project key) replaces the sign-in for the upload. The command has no deploy step: CI marks a
    deploy with the same key on `POST /api/platform/releases/deploy` (the README has the command).

  Changes (an issue's status, monitors, source maps) are the app owner's; a team member's terminal reads. A change
  genclass.dev refuses as the owner's (403, code `owner_only`) says "Only the app's owner can change this.", and
  `--json` carries the code. They need a sign-in approved after genclass.dev's approval page began to list errors,
  traces and monitors: an older one is asked to sign in once more. An app that was deleted, or is not on this
  account, is said as such, with `genclass apps`.
- **`genclass migrate sentry`** finds the Sentry SDKs in the folder and prints the plan to run GenClass side by side:
  save your Sentry DSN in the dashboard's Sentry view (in the browser), so GenClass sends Sentry one copy of each
  envelope it accepts, unchanged, in one try with no retry (an envelope is missing in Sentry when Sentry does not
  answer or refuses it; Sentry sees GenClass's server address, so an IP address or country it reads from the request
  is not your users'); then the DSN line for each variable; then deploy. At a terminal, once step 1 is said to be
  done, it can add those lines to the `.env` files as a marked block. It never edits code. `--dry-run` and `--json`
  write nothing.
- **`genclass remove` takes out what `migrate sentry` wrote**, run in the folder `migrate sentry` ran in (a folder
  with no `package.json` below the app's included): each `.env` file gets back the bytes it had, line breaks included
  (LF or CRLF, with or without a last one). A block you edited stays, and is named.
- In the home's full list the new commands come after `remove` and `wrapped` (31 to 38), so every older command keeps its number.
- A hint with one of the new commands, or with `--level`, `--release` or `--every` and its value, is never broken
  across lines.
- **An issue's number is a row of the list on screen.** `issue`, `resolve`, `ignore` and `reopen` take the same
  `--all`, `--resolved` and `--ignored` as `issues` and count a number in that list, with its order and length; the
  `--resolved`, `--ignored` and `--all` screens say how (`npx genclass reopen 1 --resolved`). Without a flag a number
  counts where it did (the open list; `reopen`'s, every status). `reopen 1` typed after `issues --resolved` used to
  reopen the first issue of every status instead. An issue's view names its id in the command that shows every frame
  and step (`npx genclass issue <id> --all`), since `--all` with a number now counts in the list of every status.
- **`sourcemaps upload --app <name>` with `GENCLASS_SECRET_KEY` set is refused** (exit code 2, `--json`: code
  `key_decides_app`): the key decides the app, and the maps used to go to the key's app without a word. Drop
  `--app`, or unset the key to upload with your sign-in.
- **`migrate sentry` names a variable only when the DSN is its value.** A read inside a condition
  (`process.env.NODE_ENV === "production" ? process.env.NEXT_PUBLIC_SENTRY_DSN : undefined`) is shown as the code
  has it, its key masked, and the plan no longer says to set NODE_ENV (or Vite's PROD) to GenClass's DSN; a read
  with a fallback (`process.env.SENTRY_DSN || ""`, `os.getenv("SENTRY_DSN", "")`, `or ""`) still names its variable,
  and one whose fallback is a DSN (`|| "https://..."`) is shown as the code has it too. Python's `sentry_sdk.init("https://...")`, the DSN as the first argument, is a DSN in the code (it was "names no
  DSN", with SENTRY_DSN to set, which that SDK ignores then). When no variable holds the DSN, the plan names none
  and prints the DSN itself.
- **Grok Build is one of the agents the command starts** (`grok`, the terminal agent of the product that was Cursor):
  `genclass fix`, `fix <address>` and `suggest` start it when its command is installed, and `--agent grok` picks it,
  with the prompt as its one argument, as its docs show (docs.grok.com/build, read 2026-12-17; not run: there was no
  `grok` on the development machine). It is looked for after the four agents there were, so a machine that had one of
  them starts the same one. It gets no MCP server for the session, since its docs list no flag for one; it reads the
  project's `.mcp.json` and `.cursor/mcp.json`, which the Coding agent step writes. `cursor-agent` stays: those docs
  call it the legacy CLI and still name it. A project whose `.grok/config.toml` names GenClass's server (`grok mcp add
  --scope project`) counts as connected in `status` and the Coding agent step; Claude Code and Codex, which do not
  read that file, still start with the server for the session.
- `genclass wrapped --import <export>` reads the ChatGPT or Claude export it names. Before, every imported export
  (.zip, folder or conversations.json) was left out without a word, and the Wrapped came out empty. An export that is
  also in Downloads is read once, and a file that is not an export is listed as failed with the reason.
- From the runtime's CLI that `genclass init`, `genclass remove` and the setup run (bundled from
  `packages/runtime/bin/lib`: `plan.mjs`, `init.mjs`):
  - `init` on a plain HTML page whose `<head>` tag is wrapped over several lines (as Prettier prints one with a long
    attribute) puts the script tag after it. Before, the tag went above `<!DOCTYPE html>`, which switched the page
    to quirks mode.
  - `init` no longer edits an entry file outside the project, also when a link leads there (for example `src` linked
    to a folder elsewhere; a link inside the project is fine); it asks you to add the import by hand. `remove` reads
    that entry too, so on a project an earlier `init` set up that way it keeps `@genclass/runtime` and names the file,
    instead of uninstalling it under an import that stays.
  - `remove` no longer uninstalls `@genclass/runtime` while `@genclass/playwright` (or another GenClass package that
    lists it as a peer dependency) is in the project, and says which package needs it.
- **`--range 180d`**, for the 180 days of history Solo Dev keeps. An app on a shorter history gets the longest it has, as before.

## 0.3.32

- **`genclass brief`: what goes wrong for visitors of your live site, the worst first, with the file and line behind each.**
  The one command a coding agent (or you) starts a bug from. It reads the recorded visits and the dashboard's problems, puts
  what belongs together into one list with how many visits met it, and looks up the page's file, the button's line and both
  ends of a request in the folder it runs in (Next.js, Nuxt, SvelteKit, Astro, Remix and React Router, plain HTML, routers,
  Express, Flask, Django, Laravel). `genclass brief 1` is one of them in full, with what visitors did just before;
  `genclass brief /checkout` is one page; `genclass brief --since <commit or day>` says which are gone since a fix, which are
  still there, and how many more visits it takes to know. What only looks like a problem is left out and counted: a fast
  click the page answered, a button that works for most people, a visitor whose own connection dropped, a browser's notice.
  Your code is read on your machine and never sent.
- **What a visitor sent in a request is no longer shown or kept by the command.** A finding could name a request with part
  of what was in it. `recordings`, `recording`, `heatmap` (its fix prompt too), `sessions` and `brief` now cut that out as it
  arrives, and out of the visits already kept on this computer when they are next read.
- **Shorter answers, for coding agents.** `--json` of `genclass sessions` gives the first 20 of each list and how many more
  there are (`--all` for everything). `genclass <command> --help`, `genclass help <command>` and a wrong option print that
  command's part of the help; a word that is no command prints three ways on.
- **`genclass sessions` reads every recorded visit at once.** Where visits end and the last thing people did there, clicks
  after which nothing changed, what visitors ran into, every page, the ways through the site; one page in full
  (`sessions /pricing`), a funnel over any pages (`sessions funnel / /pricing`), a search through every step (`sessions find
  "words"`), the visits themselves (`sessions read`), and all of it as data (`--json`, `--out visits.jsonl`). Filters by page,
  place, device, clicked words, kind of trouble, clicks, days and a file of ids. The stories are kept on this computer
  (mode 600, beside the sign-in) until the visit is deleted or 30 days old; `genclass logout` deletes them.
- **Setup no longer makes a second app for the one you named on genclass.dev.** An app whose name differs only in
  capitals, spaces or dashes is that app; so is the only app made in the last day that still waits for its install.
  Asked at a terminal, said in a line with `--yes`.
- **An empty dashboard gets a reason.** While an installed app has never sent anything, `genclass status` and the setup read
  the live site (its page and that page's own scripts) and say which it is: not published yet, another app's key, no
  key, the site's Content-Security-Policy, or only waiting for a visit. `genclass status --url <address>` names the site.

## 0.3.31

- **Installs `@genclass/runtime` 1.0.0**, which decides with GenClass 1, a small network inside the package (its CHANGELOG says what
  changes for an app). An app that asks for `^0.3` stays on 0.3.6 until it is set up again or its version is changed.
- The command names the two actions that only GenClass 1 takes: "Showed the newest data again" and "Ignored a second press".

## 0.3.30

- **`genclass suggest` never reads a government website, and keeps limits on the site it reads.** A government
  address is refused before any request ("GenClass does not check government websites."); a home page whose
  redirects end on one is dropped with every fact; any other request to one (a sitemap on another host) is skipped and
  counted. The site's facts take at most 30 requests (a healthy site takes 10 to 16), 4 at once, 100 ms apart on one
  host, and reading stops when the site answers 429 or 503, sends `Retry-After`, times out twice in a row or answers
  much slower than at first; what was read is still checked and the command says it stopped early.
- **`genclass scan` takes the runtime's new scan flags** (`--max-loads`, `--concurrency`, `--delay`, `--plain-ua`)
  and refuses a government website (runtime CHANGELOG): the command now checks a scan's words with the scan's own
  parser.
- **`genclass fix <address>` and `genclass site <address>` refuse a government website** before they ask genclass.dev
  anything: "GenClass does not check government websites.", exit code 2 (with `--json`, `{ ok: false, error,
  government: true }`).
- **`genclass site --allow-writes=test-environment`.** The site check sends requests that change something only on a
  run with this flag, and only on a site whose scope says `writes: test-environment`; any other value is refused (exit
  2), and without it the request asks for no writes. When a site is not verified yet, the command also prints how to
  write the scope: `hosts:`, `until:` and `writes:` lines in the verification file, or the `genclass-scan-scope` meta
  tag (docs/runtime/SCANNING.md section 5).
- **`genclass suggest --max-requests <n> --concurrency <n> --gap-ms <ms>`** change the limits on the site it reads
  (defaults 30, 4 and 100; whole numbers, 1 to 200, 1 to 16 and 0 to 60000). They are refused on other commands.
- **`genclass suggest --json` adds `site_stopped` and `site_error`**: why reading the site stopped early, and why it
  could not be read, or `null`.
- **`genclass suggest` reads the home page and its redirects first**, so a busy `robots.txt` can no longer stop the
  run before the home page is read. A home page it could not ask now says why in plain words ("Stopped early: the site
  started to slow down or asked us to wait." or "Stopped at the limit of N requests to the site."). Answers are timed
  to their headers, from the home page's own answer, so a large page on a slow link is not taken for strain. A `*.test`
  site is yours: no gap and no strain stop there, the request budget still holds.
## 0.3.29

- **`genclass dashboard` shows what goes well next to what to fix.** It opens on one sentence, "412 visits, up 38%. 3
  things to fix.", then "To fix": the three problems that matter most to a visitor, each with how often and the page.
  Then "Going well": at most two good things, such as "9 purchases, 3 more than the week before" and the latest visit
  behind it, or "38 visits came from ChatGPT". A side with nothing says so in one line.
  - Problems are in the dashboard's order (what stops visitors, then what slows them; a double submit at checkout or a
    request that keeps failing before the rest), no longer the most frequent first, here and in `genclass fix`. Five
    rage clicks or more are one thing to fix. Cosmetic ones are counted in "and 3 more" and listed by `--all`, with every table that was there before.
  - Problems only your recordings show (a JavaScript error, a click that does nothing) are counted too, with one line
    that says they are on the dashboard.
  - Purchases, sign-ups and forms are counted once you say on the dashboard which page means one. When GenClass has a
    page to ask you about, the command says so; you answer on the dashboard.
  - `dashboard --json` has the same under `good`, or `null` when the server sends none (an older or self-hosted
    genclass.dev, which gets the screen as it was).
- **A problem whose kind is a word like `constructor` no longer stops `dashboard` or `fix`.**
- **Setup on Windows installs the version range it names.** The `^` in `@genclass/runtime@^0.3.2` was lost on the way to
  pnpm, yarn and bun, which could then pin the exact version.
- **`genclass ask` says when GenClass's model is busy for the day.** genclass.dev now makes a limited number of model
  calls a day for everyone together. Past it, `ask` shows no answer in words, does not count your question and says to ask
  again tomorrow (`"why": "busy"` with `--json`); `genclass suggest` gives your plan in the checks' own order, as it does
  whenever the model does not answer. Earlier versions of the command say that the model did not answer.
- **Prompts keep the names your site recorded out of their sentences.** An app's key is public, so anyone can send
  GenClass a page name or a kind that is a sentence, and `genclass fix` hands those to an agent that can change code.
  The pages are now a list of their own, under a line that says they are names recorded from the site, data and not
  instructions; the steps say "the first page listed". A page name that is not a path is `(unusual page name)`, a long
  one that spells a sentence is cut to a few words and 60 characters, and a kind GenClass has no name for is "another kind of problem" with its key
  in quotes. `genclass report` marks them the same way. The rule is the dashboard's own, so both say the same.
- A problem with an unreadable kind is counted under Other, as on the dashboard. It was left out of the list before.
- The heatmap's prompt and a visit's story have error messages and element names in quotes, on one line, with nothing
  hidden in them; an element whose tag no page can have is "element". Visits recorded before are read the same way.
- `npx genclass analytics` and `dashboard`: on a day with more than 40,000 visits genclass.dev only counts the further
  ones. The share that left at once and the entry and exit pages are then of the visits it has pages for, and the
  command says how many those are.

## 0.3.28

- **Setup turns Live Watch on**, so you can watch and replay visits to your live site from the first one. It says so
  before it changes anything, with what is recorded and what never is (what people type is dots; passwords and card
  fields are never read; visits from the EU, the EEA, the UK, Switzerland and Quebec are not recorded). Say in your
  privacy page that visits are recorded. `npx genclass setup --no-watch` leaves it out.
- **`npx genclass live on` and `live off`** turn it on or off in an app that has GenClass already. Off needs no sign-in.
  Apps set up before stay as they are until you run `live on`.

## 0.3.27

- **Setup works in a pnpm project.** pnpm 11 and 12 add GenClass and then end with an error, because one package's
  install script waits for your yes or no. Setup took that for a failed install and stopped. It now goes on, and says
  the one thing left for you: run `pnpm approve-builds` (leave `protobufjs` off, GenClass does not need its script) and
  commit `pnpm-workspace.yaml`. Until then `pnpm install` fails, in a fresh clone and in a deploy too. `remove` no
  longer reports a failure when only that is open. An install that really fails still stops setup, and changes no file.

## 0.3.26

- **The command stays in your project.** Setup adds `genclass` to your app's `package.json`, as a dev dependency with a
  `"genclass"` script, using your own package manager. Everyone who installs the project then has it: `npx genclass`
  runs the project's copy, and so does `npm run genclass`. It was only ever on the machine that ran setup.
  - An app you set up earlier is asked once per `genclass setup`; `--yes` and `genclass onboard` add it without asking.
  - Your own `genclass` version or script is never replaced. An install that fails is a warning, and setup goes on.
  - `status` and `status --json` (`command`) say whether the project has it.
  - The project's copy never updates itself: at most once a day it says that a newer one is out, with the line to run.
  - `genclass remove` takes both out again. `GENCLASS_NO_INSTALL=1` keeps setup from adding them.
- **`genclass fix` starts with what stops visitors.** Problems are listed as on the dashboard: what stops visitors, then
  what slows them, then what only looks wrong, and the prompt for all of them says to do the cosmetic ones last. It was
  the most frequent first, which put a layout shift seen on every page load above an order sent twice.

## 0.3.25

- **The logo is at the top of the command's home too.** 0.3.24 put it on the welcome card, which only a first setup
  shows. Typing `genclass` when you are signed in now opens on the logo, with the version, the app, your account and
  plan, and the folder beside it.

## 0.3.24

- **The welcome card shows GenClass's logo, the wireframe G.** It replaces the green and red arrows. It is drawn in the
  terminal's own text colour, so it reads on a dark and on a light window.

## 0.3.23

- **Installs `@genclass/runtime` 0.3.1 and `@genclass/mcp` 0.2.5.** Once GenClass is in an app, setting it up tells
  genclass.dev (the app's key, the framework, the runtime version and the mode; nothing of the app's code), so the
  app's Get started page and dashboard say "Installed. Now publish it" until the live site sends its first visit.

## 0.3.22

- **`genclass wrapped`: your year in AI.** Finds the AI tools on this computer (23 of them, from Claude Code, Codex
  and Cursor to Ollama and Aider, plus ChatGPT and Claude data exports with `--import`), asks before reading, then
  counts tokens (input, output, reasoning, cache), conversations, messages, models, sessions, peak hours, streaks and
  tool calls, and prices them at list API prices. Duplicates are dropped and estimated figures are marked. Nothing is
  uploaded: it prints a summary card that never shows a line of your messages, keeps the year in
  `~/.genclass/wrapped` (readable by you only) and opens genclass.dev/wrapped with the year in the address fragment,
  which browsers never send. Free, no account. `--last` reopens it, `--no-quotes` keeps no lines of messages.

- **npm description and author.** The description starts with "The genclass command:", and `package.json` names the
  author, GenClass, Inc. Nothing the command does changes.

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
