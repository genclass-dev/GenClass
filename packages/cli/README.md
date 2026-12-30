# genclass

GenClass in your terminal: one command that sets it up, shows what it finds on your live site, has it fixed, and
answers questions about your app.

```bash
npx genclass
```

Run it in your web app's folder. The first time in an app, it shows where the project stands and walks you through
the next step: one Enter per step. Stop at any point: `npx genclass setup` goes on from what is true now. Once
GenClass is in the app and you are signed in, `npx genclass` opens the command's home, which names the steps left.
Every command works with a free genclass.dev account; paid plans add apps, history, model runs and a team
([genclass.dev/pricing](https://genclass.dev/pricing)).

`npx genclass setup` in an app that has GenClass, with the test workflow next:

```text
  ╭─ GenClass ───────────────────────────────────────────── v0.3.32 ─╮
  │                                                                  │
  │                          Welcome back!                           │
  │                                                                  │
  │                                ▄▄▄▟█▌                            │
  │                          ▗▄▟███▛▀▀▀                              │
  │                         ▗██▜▌                                    │
  │                         ▟█▌▐▌                                    │
  │                        ▗█▛ ▐▌     ▄▄▖                            │
  │                        ██▘ ▐▙     ▝██▖                           │
  │                       ▐█▛  ▐▛▜▙▄   ▝██▖                          │
  │                       ▀██▄ ▐▌  ▝▀█▄▖▝▜█▖                         │
  │                         ▀███▌      ▀▜███▖                        │
  │                           ▀██████████████▖                       │
  │                                                                  │
  │                       shop • Vite + React                        │
  │                   ada@example.com • Free plan                    │
  │                           ~/code/shop                            │
  │                                                                  │
  ╰──────────────────────────────────────────────────────────────────╯

  ✔  Done     Account • Runtime • App plan
  ●  Next     Add the test workflow
  ◌  Waiting  Dashboard: deploy, then open your site once
  ○  Later    GitHub App • Coding agent • Suggestions

  ▎ Next  Add the test workflow
  ▎ One new file, .github/workflows/genclass.yml. Your tests are not
  ▎ changed.

  ────────────────────────────────────────────────────────────────────
  ❯ Enter to continue · d every part · s skip · q stop
```

The view stays that short. Press `d` (or run `npx genclass status --all`) to see every part with what is known about
it, and `d` again to fold it back.

## It stays open

When the walk is done (or you press `q` to leave it for later), the command does not end. It asks what next:

```text
  What next? A number, a command, or a question.
   1  dashboard    what GenClass found on your live site
   2  problems     every problem, by kind and page
   3  analytics    visitors, pages, sources, clicks
   4  events       the latest events, one per line
   5  fix          hand a problem to your coding agent
   6  ask          ask about your app (or just type it)
   7  connections  alerts, GitHub, your coding agent
   8  suggest      what your app is missing
   9  profile      your account and plan, and upgrade
      help         every command   q leave

  ❯ which page loses the most visitors?
```

Type a number, a command, or a sentence: a sentence is a question about your app. `q` leaves. Everything here is
also a command of its own (`npx genclass problems`), so scripts and coding agents use the same things.

**Every command on a free account.** Since 4 December 2026 every command works on Free: the setup, the dashboard
and its views, `fix`, `ask`, `suggest`, `site`, recordings and the account's side. Free covers up to 3 apps; paid
plans add apps, history, model runs and a team ([pricing](https://genclass.dev/pricing)), and `npx genclass upgrade`
opens one in your browser (the card is asked for on Stripe; the command never sees it). An app past the apps your
plan covers (the oldest are covered first) waits on its plan page until a plan covers it; plans bought before 13
November 2026 keep every app they cover. What the website's page check gives without an account, the command gives
too: `scan <url>` and `fix <url>` need no sign-in, and show a page's score and its three worst problems in full,
which `fix` hands to your coding agent; signed in, every finding.

**In your project.** Setup keeps the command in your app: `genclass` as a dev dependency and a `"genclass"` script in
its `package.json`, added with your own package manager (npm, pnpm, yarn or bun). Commit both files it changes, and
everyone who installs the project has the command: `npx genclass` runs the project's copy, and so does
`npm run genclass` (with a command: `npm run genclass -- status`). An app you set up earlier is asked the next time you
run `npx genclass setup`. A version or a script you wrote yourself is never replaced, an install that fails is a
warning, and a page without a `package.json` is left as it is. The project's copy changes only when you update it:
when a newer one is out it says so, at most once a day, with the line to run (`npm install -D genclass@latest`).
`npx genclass remove` takes both out again, and `GENCLASS_NO_INSTALL=1` keeps setup from adding them.
`remove` also takes out the runtime, GenClass's entry in your MCP file, the skill, `.genclass/`, and the test workflow
while it is exactly the file setup wrote. `.genclass.local` and the dashboard on genclass.dev stay.

**Just `genclass`.** Outside a project that has it, `npx` runs the command without installing it, so the first
`npx genclass` or `npx genclass setup` on a terminal installs it (`npm install -g genclass`, said on screen;
`npm uninstall -g genclass` takes it out, `GENCLASS_NO_INSTALL=1` turns it off). After that you type `genclass`, and
every screen says `genclass` instead of `npx genclass`. The installed command keeps itself current: after a command on
a terminal it asks npm, at most once a day, and updates itself when a newer `genclass` is out (or says how to by hand,
when it cannot); never with `--json`, in CI or with `GENCLASS_NO_INSTALL=1`.

## Every part, in order

| Part | What the step does | What it changes |
|---|---|---|
| Account | Opens genclass.dev in your browser; you approve a short code there. | A session file in your user config folder. Nothing is typed in the terminal. |
| Runtime | Adds GenClass to the app: one import (or script tag) and the package. It watches the page in your users' browsers for lost edits, double submits and old data shown over new, and only reports, to the console and your dashboard. Nothing is drawn on your pages. Visitor analytics are on too (`analytics: true` next to the app's token): page views, time on a page, scroll depth, clicks per element (never its text), where visits come from and the device class, with no cookies and nothing from localhost. `npx genclass setup --no-analytics` leaves them off, `npx genclass analytics off` turns them off later. Where the law asks for a visitor's consent to analytics (the EU, EEA and UK), set up without them and call `GenClass.runtime?.analytics?.start()` once the visitor agrees. Live Watch is on too (`watch: true`): you can watch and replay each visit to your live site. What people type is dots, passwords and card fields are never read, and visits from the EU, the EEA, the UK, Switzerland and Quebec are not recorded. Say in your privacy page that visits are recorded. `npx genclass setup --no-watch` leaves it out, `npx genclass live off` turns it off later. | Your entry file, a new `genclass.config.js` (or `.ts`) with the app's token and options, and `package.json` (the runtime, and the `genclass` command as a dev dependency with a script). On Vite 7 or earlier also two settings in the Vite config. You see the code change first. `genclass remove` undoes it. |
| App plan | Only for an app past the apps your plan covers: it waits on its plan page in your browser until a plan covers it. An app your plan covers has nothing to choose here. | Nothing in your project. |
| Dashboard | Waits for your live site to be opened once. GenClass sends nothing from localhost. | Nothing. |
| Test workflow | Runs your Playwright tests once more per pull request with slow and reordered responses. | One new file, `.github/workflows/genclass.yml`, which you commit. |
| GitHub App | Comments on a pull request when a page ends up wrong, with the steps to see it. The command opens GitHub's install page and waits for the answer. A repository that was renamed on GitHub is looked up under its new name. | Nothing in your project. The app cannot read or change your code. |
| Coding agent | Gives Claude Code, Cursor and other agents GenClass's tools and its skill: ask what went wrong, replay it, check the fix. | `.mcp.json` (or `.cursor/mcp.json`), `.claude/skills/genclass/SKILL.md`, and three lines in your app's entry file that connect the running app in development. You see them first, and a production build drops them. |
| Plan | Your plan. On Free it is optional: nothing waits for it, and a paid plan (more apps, history, model runs, a team) opens in your browser with `npx genclass upgrade`. | Nothing in your project. The payment is on Stripe's page; the command never sees a card. |
| Suggestions | Tells you what your app is missing, most important first. | Nothing in your project. |

On a terminal, Enter starts a step and is the yes for what its sentence says it writes. While a step waits for you
in the browser (the sign-in, GitHub), Enter stops the wait and the walk goes on. A part that does not apply
is left out and says why: no Playwright tests, not a GitHub repository, not a web app.

## Fix what the page check found

```bash
npx genclass fix shop.example.com
```

The command under a report's score on [genclass.dev/scan](https://genclass.dev/scan). Run it in the app's folder: it
reads that page's report (or checks the page, about a minute) and hands the findings to your coding agent: Claude
Code, Codex, Cursor, Gemini CLI or Grok Build. No sign-in needed: signed out you get the three worst findings in full, as on the
website, and the screen says how many more there are; signed in to genclass.dev, on any plan, every finding.
Enter starts the agent, `c` copies the prompt, `p` prints it; `--print` and `--json` print it for a script or an agent. Claude Code and Codex start with GenClass's MCP server attached for that session (nothing is installed), so they
can also replay a problem and prove the fix.
GenClass changes no code: the agent does, and you approve each change.

## Find the holes in your code

```bash
npx genclass cyber
```

Cyber Safe on the whole repository, in under a minute for most. It finds:

- **the ways into your app** (routes, server actions, webhooks, scheduled jobs), what each does, and in which of them it
  saw no check of who is asking. About fifty frameworks (Symfony, Sinatra, Tornado, gRPC and more) are [not read
  yet](https://github.com/genclass-dev/GenClass/blob/main/docs/cyber-safe/README.md#the-sets-of-rules), or only in part;
  the screen names the ones your app uses;
- **holes in your code**: a visitor's words that reach a script tag, a database query, a shell, a file or an address the
  server opens; prices taken from the browser, records anybody can read by changing a number, keys in the code, and
  more, in JavaScript and TypeScript, Python, PHP, Ruby, Go, Java and Kotlin (C# in part), and in your workflows,
  containers, hosting settings and database rules;
- **packages with a known flaw**, now and in your git history: malicious releases, flaws attackers are using, the
  version that ends each one (asked about again before it is recommended), and which file of yours uses it. It reads the
  lockfiles of npm, pnpm, yarn, bun, Python, Rust, PHP, Ruby and Go; Maven, Gradle and NuGet lists are not read yet, nor
  is a list with no lockfile beside it (npm's is, by the lowest versions it allows), and it says so;
- **the shields that are up, and the ones that are not**, with the exact text to put each one up.

Next to a hole it says how many published flaws are of its kind and how many of those were used in real attacks, from
CISA's list, where that list has any. What it knows it could not check is under "Not checked".

| | |
|---|---|
| `npx genclass cyber` | what to fix now in full, the rest in a line each, then Enter hands it to your coding agent |
| `--all` | everything, with each rule's name and the text for every shield |
| `--review` | your coding agent goes through the ways in one by one, the riskiest first, for what no rule can see. With `--print`: the exit code is 2 when there was no code to go through, else 0 |
| `--logs access.log` | attacks somebody already tried on your site, from the access log of a web server (Apache, nginx, Caddy), Cloudflare or Vercel (`.gz` too; the file stays on your computer) |
| `--print`, `--json` | the prompt, or everything as data. For scripts: exit code 1 when something is to be fixed now, 2 when nothing was and the check could not run in full (OSV or CISA's list did not answer, a list of packages could not be read, a wrong folder, not signed in), else 0 |
| `--copy` | puts the prompt on your clipboard |

It needs the free sign-in most commands ask for once. Your code is read on your computer, and GenClass sends it nowhere.
If you hand the findings to your coding agent, it gets the lines they are about. Package names and versions are looked
up at OSV and the package registries, flaw numbers at FIRST and the CVE Program. A place that is meant to be as it is:
write `genclass-ignore <rule>` and the reason in a comment on the line or right above it (`--all` shows the rule's
name). Rules see only part of the holes, so run `--review` too ([what we
measured](https://github.com/genclass-dev/GenClass/blob/main/docs/cyber-safe/README.md#measured)). Neither replaces
somebody trying to break in with your permission.

Nothing of the project is started or changed. For a repository that is not yours, start it from a folder of your own, so
that `npx` does not take a program from that repository: `npx genclass@latest cyber --cwd path/to/repository`.

## Check your whole site

```bash
npx genclass site shop.example.com
```

The site check, deeper than the page check: genclass.dev opens your site's pages from that address, checks their
links, clicks buttons, tabs and menus on each (never ones that sign out, delete, pay, send, save or submit), runs
axe-core and reads each first screen. It takes up to about five minutes, then hands the findings to your coding agent
the way `genclass fix` does. It checks only a site you have shown is yours: the first time, it prints a meta tag for
your home page and a file for `/.well-known/genclass-verification.txt`, and checks again when you press Enter (a site
with GenClass set up from your account counts already). To check the pages behind a sign-in, answer yes and give a
test account, never a real one: the password is typed unseen, sent to genclass.dev for that check only, and never
kept. For a script or an agent: `--user <name>` with the password in `GENCLASS_TEST_PASSWORD` (never on the command
line), `--login-page <url>`, `--json`, `--print`, `--out <file>`. Like every command, it works with a free account.

## Your app in the terminal

```bash
npx genclass dashboard
```

Your live site in one screen: how many visits and how many things to fix, the three that matter most to a visitor, what
is going well (purchases, sign-ups, forms, where visits come from), then the numbers, what your coding agent did with
the findings, what the GitHub App is doing, and what the last suggestions run left to do. An example, with made-up
numbers:

```text
  GenClass • shop                                                 Vite + React
  ada@example.com • Free plan
  ────────────────────────────────────────────────────────────────────────────
  1,000 visits, up 11%. 7 things to fix.
  last 7 days · last page 3 minutes ago

  To fix
    14  the same request went out twice  /checkout
     3  a request keeps failing          /cart
    11  old data replaced newer data     /search and 1 more
    and 4 more: npx genclass dashboard --all

  Going well
    9 purchases, 3 more than the week before
      Latest: a new visitor from ChatGPT, in Canada, 2 hours ago.
    38 visits came from ChatGPT
      4 of them made a purchase.

  Page loads     1,204      Problems found 30
  Handled        12         Visual checks  9
  Problems       ▁▂▂▅▃▇█  over the period
  Visitors       3,100 page views · 42% left after one page
                 came in on / (700), /pricing (200)
  Coding agent   3 found · 2 reproduced · 1 fixed · 1 with a test
  GitHub App     reviewing · 4 pull requests so far
  Suggestions    7 to do, 2 urgent · checked 2 days ago · npx genclass suggest

  In the browser  https://genclass.dev/account/apps/proj000000000001
```

Purchases, sign-ups and forms are counted once you say on the dashboard which page people land on after one. When a
side has nothing to show, one line says so. Problems only your recordings show are counted too; the dashboard lists
them.

`--range 24h`, `7d` or `30d` (a plan with more history: `90d`, `180d`, `1y`) picks the period, `--all` shows every row,
`--app <name>` another app of your account, `--open` the browser dashboard, `--json` the same as data. These are the
numbers your dashboard on genclass.dev shows, cut by the same plan rules.

Each part of the browser dashboard has its own view, short first, `--all` for every row:

| | |
|---|---|
| `npx genclass problems` | what was found, by kind and by page, the measured visual checks, what GenClass stopped on the visitor's screen, how it compares with the period before |
| `npx genclass analytics` | visitors: visits, page views, time on a page, where people come from, devices and countries, what gets clicked again and again. One part in full: `analytics pages`, `sources`, `devices`, `clicks`, `paths`, `funnels`. `analytics on` and `analytics off` turn the counting on or off in this folder's app (the setup turns it on) |
| `npx genclass events` | the latest events one per line: when, kind, how sure the model was, the page, and what GenClass did |
| `npx genclass health` | how GenClass itself runs on your pages: model loads, where it ran, decision time, what was not checked, runtime versions |
| `npx genclass report` | the period as Markdown, to paste or pipe (`--out report.md` writes a file) |
| `npx genclass export` | every stored event of the last 7 days as a file, JSON Lines or `--format csv`; `--from` and `--to` pick other days, both included |

## Recordings, Live Watch and the heatmap

The setup turns recording on (`watch: true` next to the app's token; never what a visitor types). An app set up before
genclass 0.3.28 turns it on with `npx genclass live on`, and `npx genclass live off` stops it. The dashboard's Live
Watch, Recordings and Heatmap are in the terminal too:

```bash
npx genclass recordings        # the recorded visits, newest first
npx genclass recording 1       # one visit as a story (a number from the list, an id, or latest)
npx genclass live              # who is on your site right now
npx genclass heatmap           # where visitors click, every page's FCP and LCP, what to fix
```

A visit is read as sentences: the pages in order, what was clicked (by the words on it and its place in the
markup), which clicks changed nothing, rage clicks, JavaScript errors, and how fast each page painted. That is what
a coding agent needs to know what happened, so `npx genclass recording <id> --json` gives it the same as data.

`npx genclass heatmap` shows every page's first contentful paint (FCP) and largest contentful paint (LCP) as the
exact 75th percentile in milliseconds, with "Good", "Needs work" or "Poor" from five page loads on, the element that
is usually the largest and where its time goes; then the most clicked elements of one page (`heatmap /pricing`,
`--device phone`, `--range 24h|7d|30d`) and how far down views got; then what to fix. One key press hands those
findings to your coding agent with a prompt (`--copy` copies it, `--print` prints it alone). GenClass changes no
code. Every plan, Free included, has the numbers, the findings, the prompt and Live Watch.

A terminal never gets a recording itself, only the story and the numbers.

### The bugs your visitors meet, with their code

`npx genclass brief` is where to start on a bug, for you or your coding agent: what goes wrong for visitors of the live
site, the worst first, how many visits met it, and the file and line behind it in the folder you run it in. Your code is
read on your machine and never sent.

```bash
npx genclass brief                                    # the five worst, each with its code
npx genclass brief 1                                  # one in full: what visitors did just before, the usual fix
npx genclass brief /checkout                          # one page
npx genclass brief --since HEAD~1                     # after a fix went live: gone, still there, or too early to say
```

### Every visit at once

`npx genclass sessions` reads all recorded visits and answers from every step in them: where visits end and the last
thing people did there, which clicks did nothing, and what they ran into.

```bash
npx genclass sessions                                 # where visits end, dead clicks, problems
npx genclass sessions /pricing                        # one page: where they came from and went, every element clicked
npx genclass sessions funnel / /pricing /sign-up      # who gets how far, and what the others did last
npx genclass sessions find "coupon"                   # every step with those words, in any visit
npx genclass sessions read --with dead --place CA     # the visits themselves, step by step
npx genclass sessions --out visits.jsonl              # every step, click and paint timing, one visit per line
```

The parts are `ends`, `dead`, `problems`, `pages`, `paths` and `list`. Filters work with all of them: `--page /path` (or
`/path/...` for everything below it), `--place` (a city or a country code), `--device`, `--clicked "words"`, `--with dead |
rage | error | finding`, `--min-clicks`, `--range 24h | 7d | 30d`, `--from`, `--to`, and `--only` or `--skip` with a file of
visit ids (your own visits, for example). `--json` gives any answer as data (the first 20 of each list; `--all` for everything). It reads the newest 1,000 visits, all of them
with `--all`, and keeps the stories next to your sign-in on this computer, so the next question is quick; visits you
delete leave that file at the next read, and `npx genclass logout` deletes it.

## Have it fixed

```bash
npx genclass fix
```

It lists what GenClass found on your live site, you pick one (or Enter for all of them), and it starts your coding
agent in the project with a prompt: what was found, where, how it is usually fixed, and the steps that reproduce it
and prove the fix with GenClass's MCP server. Claude Code, Codex, Cursor's agent, Gemini CLI and Grok Build
(`grok`) are started when their command is installed; otherwise the prompt is copied (`c`) or printed (`p`).

GenClass changes no code. The agent does, in your own session with it, where you see and approve what it does.
Nothing starts without a key press. `npx genclass fix stale --print` prints the prompt for one kind and nothing
else, which is how an agent asks for it itself.

## Ask

```bash
npx genclass ask "what is going wrong on my site?"
```

A question in your own words, answered by GenClass's model from what the runtime found on your live site: pages,
kinds of problem and counts, and with visitor analytics the sources and what people click. In the home, just type
the question; a follow-up ("and on which page?") carries up to three turns before it.

**What leaves your machine:** the question, and in a follow-up the turns before it. The numbers are read on
genclass.dev, where they already are, and go to the model (OpenAI's API) with it. No code, no file of your project.
Neither the question nor the answer is stored. The command says this before the first question and waits for Enter. Ask
and suggest share a plan's model runs a day (30 on Free; [pricing](https://genclass.dev/pricing)).

## Connections

```bash
npx genclass connections
```

Where your app's new problems are sent (Slack, Sentry, PostHog, Datadog, or a webhook of your own), what the GitHub
App is doing on the repository, whether your coding agent is connected, and whether the app has a private link.

- `npx genclass connections add slack` sets a destination up. What you type is not shown, goes to
  genclass.dev over HTTPS, is stored encrypted there and is not kept on your machine. Then `test`, `off`, `on`,
  `remove` in place of `add`.
- `npx genclass agent` shows how your coding agent is connected and what it did with the findings (found,
  reproduced, fix proven, closed). `npx genclass agent link` gives it the live site's numbers: it makes the app's
  private dashboard link and hands it to GenClass's MCP server in your own agent settings, never in a file of the
  repository.
- `npx genclass funnels add "Checkout" /cart /checkout /thanks` adds a funnel; `funnels remove "Checkout"`
  removes it.

## Account

`npx genclass apps` lists your apps (`apps new "Name"` makes one). `npx genclass plan` shows your plan, its limits
and what is used, and each app's plan. `npx genclass profile` shows your account and each app's plan with numbered
choices (upgrade, billing, sign out). `npx genclass upgrade` opens a paid plan in your browser, its free trial
first where it has one. On a plan sold per seat it says where seats are added (Manage billing), and for an app past your
plan's apps that a bigger plan covers more, with the app's plan page. `npx genclass team` shows who is on the
plan (`team invite` makes a single-use invite link, on a plan with seats).

**What a terminal may do** is listed on the page where you approve its sign-in, and nothing else: list and
create apps, add an app from its private link and write its key into your project, read your apps' dashboards, analytics
and stored events, read recorded visits as stories and the heatmap, ask the model, change where alerts go, funnels and
the private link, show the plan and the team and make an invite link. It cannot change how you sign in, pay for
anything, remove people, or delete an app or your account: those stay in the browser, and the command prints the
address. A sign-in from before 0.3.0 was approved for less, so the first command that needs more asks you to sign in
once more; so does a sign-in from before the page listed recordings, the first time `recordings`, `live` or `heatmap`
is run.

## Suggestions

```bash
npx genclass suggest https://your-site.com
```

It measures your repository and your live site against a list of checks, in plain words:

- **Launch:** HTTPS, one address for www and the bare domain, a real page title, a 404 for missing pages, somewhere
  to try a change before users get it.
- **Search:** a description, a link preview image, robots.txt, a sitemap.
- **AI assistants:** whether ChatGPT, Claude and Perplexity may read the site, and whether the page has any text
  before JavaScript runs.
- **Payments:** test keys on the live site, a secret key in browser code, a price people can see.
- **Safety:** a `.env` file in git, keys in tracked files.
- **Quality:** tests, a workflow that runs them, something that reports errors from real users.
- **Email:** SPF and DMARC, so your mail does not land in spam.

Each failed check comes with the evidence that was measured, what to do, and a prompt you can paste to your coding
agent. genclass.dev orders the list for your app and words the reasons for it.

Reading the site takes at most 30 GET requests, 4 at once and 100 ms apart, and stops early if the site slows down or
answers 429 or 503. GenClass does not check government websites. What each GenClass tool sends to a site:
[docs/runtime/SCANNING.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/SCANNING.md).

**What leaves your machine.** Requests to your own site, and, to get the plan, the checks that failed with their
evidence lines and how many passed or could not be checked, plus your app's name, framework, address, payment provider
and host, and the site's title and description. No source code, no file contents, no secrets. The command shows this
before the first time it sends it for a project; `--no-model` sends nothing. genclass.dev passes it to the model that
writes the plan, and keeps the plan it writes for your app, not what was sent.

**What every plan shows.** Every check, with its evidence, and the plan for all of them: why it matters for your app, the
first step and the agent prompt, with the model's own ideas and website designs.

## AI Wrapped

```bash
npx genclass wrapped
```

Your year in AI, from the AI tools on this computer: tokens, conversations, models, the hours you keep and an
API-equivalent bill, as a story with a character, a roast and a card to share. It asks before it reads anything,
reads only on this computer and uploads nothing: the year opens at genclass.dev/wrapped in the part of the address
browsers never send. A link is made only when you press Publish, with only the stats you ticked. It reads 23 tools
(Claude Code, Codex, Cursor, Copilot, Gemini CLI and more) and ChatGPT or Claude data exports (`--import <zip>`).
Free, with no account. More: [genclass.dev/wrapped](https://genclass.dev/wrapped).

## Commands

Setup keeps the command in your project, so `npx genclass` and `npm run genclass` run it for everyone who installs it.
The first `npx genclass` or `npx genclass setup` on a terminal also installs it on your machine, so you can type just
`genclass` (by hand: `npm install -g genclass`).

| | |
|---|---|
| `npx genclass` | where the project stands; on a terminal, the setup the first time in an app, then the home |
| `npx genclass setup` | the guided setup (`--yes`: no questions; `--no-analytics`: without visitor analytics; `--no-watch`: without Live Watch) |
| `npx genclass onboard <code>` | the whole setup in one go, with the code from Get started on genclass.dev, which shows each step as it runs (no browser sign-in: the code is it) |
| `npx genclass status` | what is done and what is next (`--all`: every part; `--json`; `--url <address>`: look at the live site and say why nothing has arrived) |
| `npx genclass dashboard` | your app in the terminal: what to fix, what goes well (`--open` the browser dashboard) |
| `npx genclass problems` | every problem found, by kind and page, and what GenClass did |
| `npx genclass analytics [part]` | visitors; parts: `pages`, `sources`, `devices`, `clicks`, `paths`, `funnels` |
| `npx genclass analytics on` \| `off` | count this app's visitors, or stop (changes one option in your code) |
| `npx genclass events` | the latest events, one per line |
| `npx genclass recordings` | recorded visits, newest first (`--all`) |
| `npx genclass recording [number, id or latest]` | one visit as a story: pages, clicks, what did not answer |
| `npx genclass brief [number or /page]` | what goes wrong on the live site, the worst first, with the file and line behind each (`--since <commit or day>`: is it gone; `--range`, `--all`, `--json`) |
| `npx genclass sessions [part, /page, funnel, find or read]` | every recorded visit read at once: where they stop, clicks that did nothing, problems (`--out`, `--json`, filters) |
| `npx genclass live` | who is on your site right now (Live Watch) |
| `npx genclass live on` \| `off` | record this app's visits for Live Watch, or stop (changes one option in your code) |
| `npx genclass heatmap [/page]` | where visitors click, every page's FCP and LCP, what to fix (`--device phone`, `--print`, `--copy`, `--agent <name>`) |
| `npx genclass health` | how GenClass itself runs on your pages |
| `npx genclass report` | the period as Markdown (`--out <file>`) |
| `npx genclass export` | every stored event of the last 7 days as a file (`--from`, `--to`: other days; `--format csv`, `--out`) |
| `npx genclass fix [number, kind or all]` | hand a problem to your coding agent (`--print`, `--copy`, `--agent <name>`) |
| `npx genclass ask "..."` | a question about your app, answered from its numbers |
| `npx genclass suggest [url]` | what your app is missing, then one number hands the list to your coding agent (`--yes`, `--no-model`, `--all`) |
| `npx genclass cyber` | the holes in your code, settings, workflows and packages, which are used in real attacks, and how to close them (`--all`, `--review`, `--logs <file>`) |
| `npx genclass scan <url>` | one page on genclass.dev's page check: its score and the three worst problems, with no account (signed in: every finding; `--local`: the visual checks on your machine, with Playwright) |
| `npx genclass site <address>` | the site check: your site's pages, links, buttons and accessibility, signed in with a test account if you like (`--user`, `--login-page`, `--out`) |
| `npx genclass connections` | alerts, GitHub App, coding agent (`add`, `test`, `on`, `off`, `remove` a destination) |
| `npx genclass agent` | your coding agent and what it did (`agent link`) |
| `npx genclass funnels` | funnels (`add "Name" /a /b`, `remove "Name"`) |
| `npx genclass apps`, `plan`, `team` | your apps, your plan, the people on it |
| `npx genclass profile`, `upgrade` | your account and each app's plan; start a paid plan |
| `npx genclass login`, `logout`, `whoami` | your account |
| `npx genclass remove` | take GenClass out of the app again, this command with it |
| `npx genclass wrapped` | your year in AI, read on this computer (`--import <zip>`, `--last`, `--no-quotes`, `--json`) |

Options: `--app <name>`, `--range 24h|7d|30d|90d|180d|1y`, `--all`, `--json`, `--cwd <dir>`, `--yes`, `--no-browser`.

Recordings are kept 30 days, so `sessions` and `brief` take a range of up to `30d`.

Exit codes: 0 when the command did its work, 1 when it failed (`scan`: when it found problems), 2 for a command, an
option or a value it cannot use, and for a scan that could not run. Signed out, a command that needs the
account exits 1; with `--json` it prints
`{ "ok": false, "error": "not signed in", "signed_in": false, "run": "npx genclass login" }` (`genclass login` where the
command is installed globally).

## For coding agents

`genclass` asks nothing when it is not run on a terminal, so an agent can drive it:

```bash
npx genclass status --json     # where things stand, "next": the command to run or what only a person can do, and
                               # "command": whether the project keeps genclass in its package.json
npx genclass setup --yes       # does every step that needs no person; prints the links for the ones that do
npx genclass suggest --json    # the checks that failed, with evidence, in order
npx genclass dashboard --json  # what GenClass found on the live site, and what goes well ("good")
npx genclass problems --json   # the same by kind and page; also analytics, events, health, agent
npx genclass fix --print       # the prompt to fix what was found (fix stale --print: one kind)
npx genclass recordings --json # the recorded visits; recording <id> --json: one visit, what the visitor did
npx genclass heatmap --json    # clicks per element, FCP and LCP per page, findings (heatmap --print: the fix prompt)
npx genclass site shop.example.com --json   # the site check (the site shown to be yours first)
npx genclass report            # the period as Markdown
```

Some steps need the person, in their browser, and the command prints the link for each: approving the sign-in,
installing the GitHub App and, for an app past the apps their plan covers, its plan page. At the sign-in,
`setup --yes` prints a link and a code and waits up to ten minutes for the person to approve, so give it a long
timeout, or have them run `npx genclass login` first. Give the person each link, wait for them, then run
`setup --yes` again. A server that still sells the command (an older or self-hosted genclass.dev) answers a command
it locks with `{ "ok": false, "needs_pro": true, "signed_in", "plan", "price", "trial_days", "checkout_url", "run" }`
under `--json`, where `run` is the command to run next.

## How it is built

One file with no dependencies, so `npx genclass` starts at once. It reuses the sign-in, project detection and
install code of `@genclass/runtime`'s own CLI ([`packages/runtime/bin`](../runtime/bin)) and installs the runtime
and MCP server versions it was built with. Sources: [`src/`](src). The server side is
[`telemetry-worker/src/cli.ts`](../../telemetry-worker/src/cli.ts) and
[`suggest.ts`](../../telemetry-worker/src/suggest.ts). Privacy: [PRIVACY.md](../../PRIVACY.md).

```bash
npm run build -w genclass          # dist/genclass.mjs
(cd packages/cli && npx vitest run)
```
