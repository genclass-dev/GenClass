# GenClass Runtime: privacy policy

_Last updated: 2026-12-02._

This policy covers the diagnostics that `@genclass/runtime` (from `0.1.0-beta.3`) sends to its maintainers. It does not
cover the website or app that uses GenClass; that site has its own privacy policy. It also covers the
GitHub App, genclass-dev[bot], for the people and organizations who install it ("The GitHub App" below).

## Who we are

GenClass is maintained by GenClass, Inc. ("we"). Contact: mehar@genclass.dev.

## What we collect

When a website runs GenClass with telemetry on (the default on public websites; off by default on localhost and
private networks unless the website's developer opts in explicitly with `telemetry: true` or a telemetry options
object; version 0.2.1 sent from those hosts by default, by mistake, fixed in 0.2.2), the browser sends us:

- **Decisions the runtime made:** what kind of event it looked at (for example a network response or a store
  write), the model's diagnosis and suggested action, its confidence, whether anything was changed or undone, and
  (from runtime 0.3.0) whether a detection was a lower-confidence "possible" one, with a count of those per page
  load. From runtime 0.3.0, routine decisions (nothing found, nothing changed) are sampled: one in four is sent, at
  most 200 per page load, and the page load's summary says how many were sent and left out; every detection is
  sent. No text from the page is included by default.
- **The situation text the model read, only if the website's developer opted in** (`include: { situation: true }`).
  This describes recent app activity: request paths, store field names and short summaries of their values
  (including app state GenClass finds on its own, such as React component state), timing, route changes, short
  error messages and short values typed into ordinary fields. GenClass removes passwords, payment details and
  fields whose names look like secrets before this text is created. Other values, such as names, emails or search
  terms typed into the app, can appear in shortened form. Developers who enable it are responsible for telling
  their users.
- **Technical details:** GenClass and model versions, settings, device type (WebGPU or WASM), load times and error
  counts, and the website's hostname.
- **Counts of the measured visual checks, from runtime 0.3.0-beta.5, only where they run** (off on public sites
  unless the website's developer turned them on): whether the checks run on the page and whether their fixes are on,
  how many problems each check found (such as text in its background's colour, or a page that stopped scrolling), the
  same per page path, and how many fixes GenClass applied on the page and undid. Never which element, its text, its
  colours or any address.
- **The page's path**, with id-like segments (and, from runtime 0.3.0, segments containing an `@`, such as an e-mail
  address) replaced by `:id` and no query string or fragment (for example `/orders/:id`), on each page load and each
  decision. Other words in the path, such as a username, are sent as they are.
- **Your approximate country**, from our server provider.
- **The website's GenClass token**, if the site set one (from runtime 0.3.0). It tells us which website the data
  came from, so that website's owner can see it on their dashboard.
- **Names of protected functions, only if the site set a token** (from runtime 0.3.0): the name the developer gave a
  function wrapped with `protect()`, on the decisions about what that function caused. A name that looks like data
  (an e-mail address, a URL, 4 or more digits in a row, a long hex id) is sent as `[redacted]`.
- **What a visitor's screen shows, only if the website's developer turned on Live Watch** (`watch: true` with a
  token; beta, from runtime 0.3.0-beta.8, off by default): the page's layout and text, the styles it can read, image addresses
  and the page's address without its query, then what changes on it, the pointer, clicks, scrolling, the window size and the device
  type, so that website's owner can replay the visit or watch it live on their dashboard. From runtime
  0.3.0-beta.11 it also holds how fast each page showed in your browser (the first and the largest paint, in
  milliseconds, with the name of the page's largest element) and where on a button or link a click landed, which the
  owner sees added up over all visits (where people click most, which pages are slow), and, when the page hits a
  JavaScript error or GenClass reports a problem during the visit, which one: the error's name, the start of its
  message and the file and line it came from (e-mail addresses and long numbers in it are sent as dots). With it we keep your
  approximate city and country, from our server provider (never your IP address). What the visitor types is
  sent as dots of the same length; password, card and one-time-code fields are never read; e-mail addresses and long
  numbers in the page's text are sent as dots; the developer can hide more. Crawlers and automated browsers are not
  recorded, and neither is any visit from the EU, the EEA, the UK, Switzerland or Quebec (we refuse those, from where
  the request comes from). Kept 30 days, shown only to that website's owner and their team, who can delete any recording at once
  (deleting the app deletes all of them), never used to train or evaluate a model. Every opt-out below turns it off.
- **How visitors use the site, only if the website's developer turned on interaction analytics** (`analytics: true`
  with a token; from runtime 0.3.0-beta.1, off by default in the runtime; the `genclass` command's setup, from
  genclass 0.3.14, turns them on for an app it sets up unless the developer passes `--no-analytics`, and says so
  before it writes anything): for each page view, the page's path (as above), how long
  the page was visible and in use (at most 30 seconds after the last mouse, key, scroll or touch input), how far down
  the page the visitor scrolled (25, 50, 75 or 100 %), and how many times each element was clicked, clicked 3 or more
  times within a second, or clicked without anything changing on the page. An element is named from the page's code
  (a name the developer gave it, an id, a link's address on the same site, the other site's address only, class names
  or its position on the page), never by its text. With a newer runtime (after 0.3.0-beta.1), also per **visit** (page
  views with no gap over 30 minutes): a random visit ID that the browser keeps in its local storage for those 30
  minutes, together with a flag saying the browser visited the site before; the website the visitor came from (its
  domain only, such as google.com); the campaign names in the link (`utm_source`, `utm_medium`, `utm_campaign`, with
  anything that looks like an ID removed); the type of device (desktop, mobile or tablet), the browser family and the
  operating system family (never the full user-agent string); and the pages of the visit in order. We do not collect
  what visitors type, where the mouse was, the order of clicks, or anything that links one visit to another, and we
  do not count unique visitors. We store only a one-way hash of the visit ID, and delete visit records 90 days after
  the visit started. We use this data only to show it on that website's dashboard (including funnels the website's
  owner sets up there: a few pages in order and how many visits reached each) and in its export, never to train or
  evaluate the model. Also, within one page load: how each page view was reached (a page load, a reload, the
  browser's back or forward button, a link inside the site), the previous page's path and the time spent before
  moving on, the element the visitor first clicked or (with the keyboard) first moved to on each page and how long
  that took, and, when the page load ends, its pages in order (at most 10) and that it ended there.

We do **not** store IP addresses, browser user-agent strings or cookies, and the runtime sets no cookies. Each page
load gets a random session ID that is not saved anywhere. Only when the website turned on interaction analytics does
the runtime keep one entry in the browser's local storage (the visit ID and the visited-before flag above); the
website's developer can remove it by turning analytics off for that visitor.

## Why we collect it

To measure how well the model works and to train better versions of it, and to show website owners how GenClass works on
their own site. Combined totals across the apps in genclass.dev accounts are shown on genclass.dev's home page and
updated once a day: how many problems GenClass found, how many of its actions ran and were not undone, and the share of
problems that were the same request or change repeated. They are counts only, from public hosts, with test and preview
hosts left out; no app, site, page or visitor is named. We do not sell the data, use it for advertising, or try to
identify individual people.

## Dashboards for website owners

A website owner can get a private dashboard link for their site's token. Whoever holds that link can see aggregated diagnostics for that site (counts of decisions, detections, possible detections and actions, the site's hostnames,
routes, the names the developer gave to protected functions, model speed, versions, the measured visual checks' counts per check and page and their fixes; with interaction analytics on,
page views, the paths between pages, time on page, scroll depth and clicks per page and element, visits per day, pages per visit, where visits
came from, devices, countries, new or returning, entry and exit pages and funnels) and a list of recent detections
(time, route or function name, diagnosis, action). Dashboards do not show the situation text. Data from browsers that opted out or
send Global Privacy Control never reaches a dashboard.

When a developer creates a token with `npx @genclass/runtime init` (runtime 0.3.0-beta.0 and
later), after approving its changes, the tool sends us the name in
their project's `package.json`. When they create one at https://genclass.dev/start, we receive the app name they
type, if any. We keep one record per token: the token, that name, when it was created,
when data first and last arrived, a one-way hash of the dashboard link's secret, and the account it belongs to, if
any. These records are kept until the owner
asks us to delete them (contact below, with the token); the dashboard data itself is deleted after 90 days.

## Errors, traces, logs and monitoring

An app's developer can have GenClass report the app's errors, how long its pages and requests take, its log lines,
its metrics and its scheduled jobs, so they can see what breaks and why. This comes from four places, and nothing is
sent from any of them unless the developer set it up with the app's GenClass project key:

- **The GenClass runtime in a web page**, only when the developer turned its monitor on (`monitor: true`; it is off
  by default), the page has the app's project key and diagnostics are on (every way of turning diagnostics off,
  listed under "How to turn it off", turns this off too).
- **GenClass's server packages** (`@genclass/node` for Node.js, `genclass` for Python), added to the app's code.
- **A Sentry SDK** the developer pointed at GenClass, by giving it an address that holds the app's project key.
- **An OpenTelemetry exporter** the developer pointed at GenClass.

The SDKs of the last two are other people's software and decide what they send. Whatever arrives, we cut it down to
this before anything is stored:

- **Errors:** the type, the message (at most 300 characters), up to 50 lines of the stack (function, file, line and
  column), the level, whether the app caught it, the page or server route, the trace it happened in, and up to 30
  earlier steps (a page's route, the kind of element clicked, a request's method, route, status and time). For a page
  with Live Watch on, the recording it happened in and the second it happened at.
- **Traces:** for each step of a request or a page load, its name, kind, start, duration and outcome, and these facts
  about it when the app reports them: HTTP method, route and status, the server's host name, the database kind,
  name, operation and statement with its values taken out, rows, the message queue's kind and name, the remote call's
  system and method, the function's name and whether it started cold, the size of the answer, whether it came from a
  cache, retries, and the type of the error that ended it.
- **Page speed:** how long a page took to show its main content and to answer a click, how much it moved while
  loading, when it froze and for how long, with the kind of element and the script file and function behind each.
- **Log lines** (at most 1,000 characters each, with up to 16 short values), **metrics** (a name, a number and up to
  8 short labels), **scheduled jobs** (its name, when it started and ended, and whether it succeeded), and how many
  sessions of each release ended well, with an error or with a crash. When an SDK names each session by its own
  random id (a Sentry SDK does), we keep a one-way digest of that id for 3 days so the session is counted once; never
  the id itself, and it is not a user's.
- **Uptime checks** the developer adds: GenClass asks the address they gave, at the interval they chose, with a plain
  `GET` that says who it is (`GenClass-Uptime/1 (+https://genclass.dev)`), and keeps only the status code and how long
  the answer took, never the answer.
- **What we take out of all text, where we recognise it:** web addresses' hosts and the part after a `?`, what a
  setting with a name like "token" or "password" is set to, signed sign-in tokens, e-mail addresses, the user name in
  a home folder's path, the ids in a route (`/orders/123` is kept as `/orders/:id`), and the values in a database
  statement. This is a best effort, not a guarantee: the rest of a message or a log line is kept as the app wrote it,
  so it can still hold a name or another value the app put into it.
- **We never keep**, even when an SDK sends them: the values of the app's variables, lines of its source code,
  request and response bodies, headers, cookies, IP addresses, anything that identifies the person using the app,
  the text of the page or of what was typed, and any trace detail not listed above.

Source maps a developer uploads are kept only to turn a stack's file and line back into the app's own source, for
that app's dashboard; they are deleted after 90 days without use, or when the developer deletes them.

We show all of this only on that app's dashboard and through the app's own tools, each with the app's own
credentials: its private dashboard link, its account, and the `genclass` command on a sign-in approved for it (see
"The genclass command and suggestions"). A developer's coding agent can read the errors (with the app's source lines
around them, from the source maps the developer uploaded), traces and page speed through `@genclass/mcp` when they
give it the app's private dashboard link (`genclass_issues`, `genclass_issue`, `genclass_trace`,
`genclass_performance`). It only reads, and what it reads then goes to the agent they chose, on their machine, under
their own agreement with its maker.

**Alerts.** GenClass makes an alert when an error (not a warning) is new, comes back after it was resolved, or
suddenly happens far more often than usual; when a scheduled job fails, misses its run or does not finish in time;
when an uptime check fails 3 times in a row; when such a job or check works again; and when a page or a request got
slower with the newest release. An alert says what the app's dashboard shows: the kind of error and, only when it is
plainly a place in the code, the function and file it was raised in; the release and environment names and the
counts; a job's or uptime check's name and what happened (the check's address without the part after a `?`); for a
slowdown, the measurement, the route, the two releases and their numbers; and a link to the app's dashboard. It never
holds a key, an e-mail address, a stack, an error's message or anything about a person using the app. It goes to the
Slack and webhook destinations the developer set up, when the plan has forwarding (a recovery goes only where the
alert it closes went). The same problems, never a recovery or a slowdown, can also go by e-mail to the account's own
address, at most once a day per app and rule, unless the account turned alerts off (see "Reports and alerts by
email"). So that each alert goes out once, we keep, per app and alert, the rule, what it was about (an error's id, a
job's or uptime check's name, a release's name), the state it last reported, and when and where it went. These rows
are deleted 2 days after an error's last alert, 30 days after a job's or uptime check's last change, after 90 days in
any case, with a job or uptime check when it is removed, and with the app.

**A copy to the app's own Sentry.** It is off until the app's owner saves the app's Sentry DSN (the address its
Sentry project gives) on the app's page in the browser. Only the owner can save, change or remove it; a terminal and
a private dashboard link can neither read nor change it. The DSN is stored encrypted, and the page shows only its
host and project number, never its key, to the owner and their team's members. While it is set, each envelope the
app's Sentry SDK sends GenClass is passed on to that Sentry project unchanged: whole, as the SDK sent it, including
what GenClass itself does not keep (one GenClass turns away unread, as too large, not an envelope or over the limit
per address, is not). Each one is sent once, without delaying GenClass's answer to the SDK, with no retry if Sentry is
slow or refuses it. Sentry sees the request come from GenClass, not from the address of the person using the app.
What Sentry does with it falls under the app's own agreement with Sentry. We keep when a copy last reached
Sentry and why the last one that failed did, with its time. The copies stop when the owner removes the DSN, when the
app moves to another account (the old owner's DSN is removed; the new owner can save their own), and when the app or
its account is deleted. The setting is deleted with the app, and when its account is deleted while the app keeps its
private dashboard link and leaves the account (see "Accounts on genclass.dev").

We keep: errors 90 days after that kind of error was last seen, traces 14 days, log lines 7 days, metrics 30 days,
page speed and release counts 90 days, the last 30 runs of a scheduled job or uptime check for at most 90 days. We
delete all of an app's records when the app is deleted, and when its account is deleted, except for an app that keeps
its private dashboard link: it leaves the account with its records (see "Accounts on genclass.dev"). We do not use
any of it to train or evaluate the model. We do not store the address it was sent from.

To stop: remove the project key from the app's setup, or turn diagnostics off in the page. A developer who sets this
up is responsible for telling the app's users, as with any error reporting.

## Accounts on genclass.dev

An account is optional: GenClass, its diagnostics and the private dashboard links work without one. A developer who
creates one (at genclass.dev/signup, or with `npx @genclass/runtime login`, runtime 0.3.0-beta.0 and
later) can keep their apps in one place. An account stores:

- **An email address:** as Google returned it when you sign in with Google, or as you typed it (trimmed and
  lowercased) when you sign up with an email and a password or add a password to your account, together with whether
  it is verified (only Google can mark it verified; we do not verify a typed address). A typed address is also your
  username. We use it for notices about your account and for the reports about your apps described below (which
  you can change or stop). A GitHub sign-in stores no email.
- **Your password, if you set one,** only as a salted one-way hash (PBKDF2-HMAC-SHA256, 600,000 iterations; the
  password itself is never stored or logged), with when it was set and last used, and how many wrong passwords were
  entered for the account in a row and when (to slow down guessing).
- **Browsers where your password was right:** a one-way hash of a random cookie value, when it was first and last
  used, and its wrong passwords in a row, so that browser can still sign in while someone elsewhere enters wrong
  passwords. Forgotten when you change your password, when you delete your account, or after 400 days unused.
- **Your passkeys' public keys** and, for each, when it was added and last used and how the browser said it connects
  (for example "this device"). The private key never leaves your device.
- **Your Google account id** (the OpenID `sub`) and **the address of your Google profile picture** if you sign in
  with Google (updated at each Google sign-in; genclass.dev shows that picture in its header while you are signed in,
  fetching it itself so your browser does not contact Google), and **your GitHub user id and login** if you sign in
  with GitHub. Google and GitHub sign-in tokens are used once and not kept.
- **Your sign-in sessions:** for the browser and for each terminal you signed in with the CLI, a one-way hash of the
  session secret, when it was created, last used and expires, when it last used a passkey, and the name the CLI gave
  itself (such as "genclass-runtime 0.3.0").
- **The apps you own:** which of the records above (token, name, times) belong to your account, and whether an
  app's private dashboard link still opens it.

Nothing else: no readable password, no IP address, no browser fingerprint, no tracking cookies. The only cookies are
the session cookie, set when you sign in, the device cookie (`__Host-gc_device`, 400 days), set when your password is
right, and short-lived cookies (10 minutes at most) that keep a Google or GitHub sign-in, and the passkey step after
a password, Google or GitHub, tied to your browser. Sessions end after 30 days in the browser and 90 days for the CLI, or when you sign out
or revoke them on your account page. To delete your account, choose Delete account on your account page while
signed in: the account, its password, its passkeys and its sessions are deleted at once, apps created in the account are deleted
with their stats, and apps that still have a private dashboard link leave the account and keep working through that
link. If you cannot sign in any more, write to the contact below from an address Google has verified for that
account, or, if you forgot your password, from the address you sign in with (GenClass cannot email a reset link
yet); an account id alone is not enough, because it can be known to others.

## GenClass on genclass.dev's own pages

genclass.dev runs GenClass itself, as any website that installed it does: on its public pages and on the pages you
use signed in (Home, Get started, New app, an app's dashboard, the report settings, the GitHub settings), and on the
sample dashboard. There it runs in heal mode with the visual fixes and Live Watch on, and reports to GenClass's own
app, which only people at GenClass can open. So on these pages you send what the sections above say a website's
visitor sends: the diagnostics, and a Live Watch recording of the page (its layout and text, the pointer, clicks and
scrolling). The text is what your dashboard shows you: your apps' names, their page paths, counts and lists of
problems.

On the pages you use signed in, the page also tells us which recording is yours: the recording's id, sent to
genclass.dev with your sign-in and kept with your account's id. People at GenClass use it to see how much each
account uses the dashboard and to open that account's recordings. It is deleted with the recording, and when you
delete your account the recordings of your own visits are deleted with it. A recording of the sample dashboard or of
a public page belongs to no account.

In a recording, e-mail addresses and long numbers are dots, what you type is dots, and a conversation with Cluks is
dots. Your app keys are dots or an empty box. On an app's Inbox and its views of its errors, traces, page speed, logs,
metrics, jobs and uptime checks, releases, source maps and Sentry copy, every text is dots, and the app's source
lines, the prompt for a coding agent and the app's key in the Sentry and OpenTelemetry settings are an empty box:
nothing an app sent is recorded there. An agent link, an export key, the setup prompts and commands, and the command that signs a terminal in are an
empty box: their text is never sent. Not recorded at all: the pages to sign in and sign up, Plans and billing (where
team invitations are also made), a dashboard opened through a private link, the email report's preview, the page
check and its reports, and, as for every app, a visit from the EU, the EEA, the UK, Switzerland or Quebec. Recordings
are kept 30 days and are never used to train or evaluate a model. Every way to turn it off under [How to turn it
off](#how-to-turn-it-off) works on these pages too.

## Teams

An account on a plan with members can make invite links. A link works once, for 7 days, and we store only a hash of
it; we send no email, you pass the link on yourself. When someone joins your team, you see the email or GitHub login
of their GenClass account and the day they joined, and they see yours. A member can open the dashboards of your apps
and nothing else of your account: not its billing, its sign-ins, its export or its forwarding settings. You can remove
a member and a member can leave at any time; deleting an account removes it from every team, and deletes its own team
and invite links.

## Moving a project to another account

The owner of a project can give it to another GenClass account by typing that account's ID (shown on its Account
settings). We then send one email to that account's address, from report@genclass.dev, saying who asks (their email
or GitHub login) and which project, with a link that works once for 7 days; we store only a hash of the link. The
person asking sees the other address only masked (its first letter and its domain). Nothing moves until the other
account, signed in, accepts. When it does, the project with its key, data and settings belongs to that account, its
private dashboard link stops working, its alert integrations, the Sentry DSN its old owner saved for it (see "Errors,
traces, logs and monitoring") and its linked GitHub repository are removed, and we email the old owner that it moved.
A request is deleted when it is accepted, declined, cancelled or replaced, after 7 days, and when either account or
the project is deleted.

## Paid plans, payments and Stripe

Free costs nothing. Solo Dev (named Team until 12 November 2026, then Pro until 29 November 2026) and Startup (named
Business until 29 November 2026) are sold on genclass.dev for an account (Solo Dev at a flat monthly price since 24
November 2026; Startup per seat, monthly or yearly, since 29 November 2026; per developer from 13 November, per
project on 12 November 2026 only), and Enterprise is agreed in writing. A plan decides what your dashboard shows,
never what is collected: an app past the apps its plan covers is still counted, and shows once a plan covers it. A
paid plan (Solo Dev or Startup; the Individual plan was one until 22 October 2026) is paid through Stripe, which
processes payments for us. We keep the number of developers a subscription pays for (for one bought per project on 12 November 2026,
which app it pays for), next to its status. When you choose Free for an app, we keep when, the reason you picked and anything you wrote (at most 500 characters), and we read them to improve our plans. When you upgrade, we send Stripe
your account's email (if it has one) and your GenClass account id, and you type your card or other payment details
into Stripe's own checkout page: they go to Stripe and never reach GenClass. Stripe handles them under its own privacy
policy (stripe.com/privacy) and keeps your invoices and receipts, which you can see under Manage billing on your
billing page.

GenClass stores only your Stripe customer id, your subscription id, the subscription's status and renewal or end date,
and your plan. Never card numbers, bank details or billing addresses. For a purchase of a plan with a custom
model trained by GenClass (Startup since 4 December 2026; the Individual plan until 22 October 2026) we also keep a record of the
purchase (account id, email, subscription id, time) so that a person from GenClass can write to the buyer to start the
work.

**Forwarding** is off unless an account turns it on for one of its apps. Then, for each new likely detection
from that app (never a possible one), GenClass sends a short record to the services that account chose (Sentry,
PostHog, Datadog, Slack or its own webhook URL): the kind of problem, the model's confidence, what triggered the
check, the page path, the runtime and model versions, the time and a link to the app's dashboard. Never text from
the page. Those services handle the records under their own terms with the account owner. The keys and URLs for them
are stored encrypted.

**Export** lets an account download, or read with an export key, the events GenClass received for its own apps, as
stored. Export keys are stored as one-way hashes.

For apps on a plan with more than 90 days of history (Solo Dev, Startup and Enterprise; the Individual plan while it
was paid for), the dashboard data and the stored events are kept longer than 90 days, at most 1 year: for a paid plan,
also for 30 days after the paid period ends; for one agreed in writing, until the agreement ends. Then they are
deleted as for every other app. Deleting your
account cancels a paid plan at once and deletes the forwarding settings, export keys and stored copies made for your apps; Stripe keeps its
own records of past payments as the law requires.

## The GitHub App

genclass-dev[bot] is a GitHub App that someone installs on their own account or organization, for all of its repositories
or the ones they pick. It comments on a pull request with what GenClass saw while that pull request's tests ran. It
does nothing on a repository where it is not installed. Installing it needs no GenClass account.

**What it can read on GitHub**, and only in the repositories it is installed on: pull requests and their comments;
the list of files a pull request changes, with which lines changed; the workflow runs of a pull request's latest
commit and the files those runs uploaded as artifacts; and one settings file, `.github/genclass.yml`. It has no
permission to read the rest of a repository: it cannot read, copy or change source code.

**What it reads for a review:** the artifact your workflow uploaded with GenClass's race files. These are small files
the GenClass test fixture writes: the names of your tests, the requests the page made (their method and path, such as
`POST /api/orders`, without query values), and one sentence per finding about what happened. We read them in memory
to write the comment and do not store them. If the artifact holds other files, we do not read them.

**What we store:**

- For an installation: the GitHub account's id and name, whether it is a person or an organization, and whether the
  app is on all or selected repositories.
- For a pull request the app commented on: the repository's id, the pull request's number, the id of our comment and
  of our check, the latest commit's id, and for each finding a one-way fingerprint, its kind, the request it is about,
  the test's title and the seeds it was seen in. This is the same text that is in the comment on the pull request.
- The ids of the messages GitHub sent us, for 7 days, so that we handle each one once.
- A count for each day: how many times the app was installed and how many times it was uninstalled. It is two numbers
  and a date. It holds no account, installation or repository, so it cannot say who installed or uninstalled. We keep
  it so that we can see whether people stay.
- If you buy or change a plan on GitHub Marketplace: your GitHub account's id and name and the plan. GitHub handles
  the payment; we never see card details.

**If you connect GitHub to a GenClass account** (optional: to see what the app is doing on your repositories, and
to show your app's production findings on your pull requests): we ask GitHub who you are and which repositories you
can reach through the app. We use GitHub's token for that question and do not keep it. We keep the answer (the
repositories' ids, names and default branches and whether you can write to them) for 30 minutes. "Continue with
GitHub" on the page GitHub shows after installing does the same and signs you in: if no GenClass account has your
GitHub identity yet, one is made with your GitHub id and login, as with any GitHub sign-in. Afterwards we keep only the link you made between a repository and one of your apps and, when the
app is installed on your own GitHub account, that your GenClass account manages that installation. When a
repository is linked, the kind, page path and count of that app's findings appear on its pull requests, where everyone
who can see the pull request can see them.

**How long:** a pull request's record is deleted 30 days after it is closed, and after 180 days in any case. When you
uninstall the app, or remove a repository from it, everything we stored for it is deleted at once. Comments and checks
the app wrote stay on GitHub, where you can delete them. The daily count of installs and uninstalls is kept: it holds
nothing about you.

**What it does not do:** it does not read your code, does not send anything from your repository to anyone else, does
not use what it reads to train a model, and does not contact you. The only messages it writes are its check and its
comments on your own pull requests.

## The genclass command and suggestions

`genclass` is a command a developer runs in their own project (`npx genclass`). It signs them in to their GenClass
account in the browser, adds GenClass to their app and shows where the setup stands. It reads the project's files on
their machine to do that. The files stay there.

**`genclass dashboard`** shows a developer their own app's dashboard in the terminal. It reads, with their
command-line sign-in, the same counts the dashboard page on genclass.dev shows for that app, and nothing else. The
page where a sign-in is approved says the terminal can do this; a sign-in approved before that page said so (before
2026-11-12) cannot, and is asked to sign in again. Nothing new is collected or stored for it.

**What a terminal can do** is what the page where its sign-in is approved lists, and nothing else: list and create
apps, show the apps' dashboards, visitor analytics and stored events, ask the model about an app, show and change
where an app's alerts are sent, its funnels and its private dashboard link, show an app's recordings as text (what a
visitor did on each page, where visitors click, how fast pages paint, who is on the site now; a sign-in approved
before the page listed this is asked to sign in again), show an app's errors, traces, page speed, logs, metrics,
monitors and releases and, for the app's owner, resolve, ignore or reopen an error, add an uptime check, remove a
monitor, mark a deploy, and upload or delete source maps (`genclass issues`, `traces`, `speed`, `logs`, `monitors`,
`releases`, `sourcemaps`), and show the plan and the team and make a team invite link. It cannot read or change the
app's Sentry DSN, change how the account signs in, pay, remove people, or delete an app or the account.
A sign-in approved before the page listed something cannot do it and is asked to sign in again. The views
(`genclass problems`, `analytics`, `events`, `health`, `report`, `export`) read what the account's dashboard and
its export already hold; nothing new is collected or stored for them. A destination's address or key typed at
`genclass connections add` is not shown, is sent to genclass.dev once over HTTPS, is stored encrypted there like one
typed on the dashboard, and is not kept on the developer's machine. `genclass recordings`, `recording`, `live` and
`heatmap` read an app's recordings as text and numbers, never the copy of the page a replay is drawn from, and cannot
delete one. A developer's coding agent reads the same through `@genclass/mcp` when they give it the app's private
dashboard link (`genclass_sessions`, `genclass_heatmap`): that text then goes to the agent they chose, on their
machine, under their own agreement with its maker. Nothing new is collected for any of it.

**`genclass ask`** (every plan) answers a question about an app in words. The question, and at most three earlier questions and
answers of the same sitting, leave the developer's machine. On genclass.dev we add the numbers that account's
dashboard already shows for the app and period (page paths, kinds of problem, counts, what the runtime did, what the
coding agent reported and, where the plan has visitor analytics, visits, sources, devices, countries and the names
of clicked elements) and pass both to a language model (OpenAI's API), then return its answer. No source code is
involved: we have none. We do not store or log the question, the numbers sent or the answer; we keep the same one
number as for suggestions, how many model runs an account used on a day, for 3 days. The command says this before
the first question and waits for the developer's Enter. OpenAI processes it under its API terms, and nothing from it
is used to train GenClass's own model.

**`genclass fix`** hands a problem to the developer's own coding agent. It builds a prompt on their machine from the
dashboard's numbers (the kind of problem, the pages, the counts) and starts the agent they have installed with it,
or copies or prints it. The prompt is sent nowhere by us, and GenClass changes no code.

**The GitHub App step** asks genclass.dev whether the app is on the project's repository, by the repository's name
(`owner/name`, read from the git remote). When the answer is "not installed", the command also asks github.com where
that name leads now (one `HEAD https://github.com/owner/name`, no sign-in, no cookies), because a repository renamed
on GitHub is known to genclass.dev under its new name. Nothing but the repository's address is sent, and a private
repository answers "not found" and is left as it is.

**`genclass suggest`** measures the project and its live site against a list of checks. Two things leave the machine:

- **Requests to the developer's own site:** its home page, `robots.txt`, `sitemap.xml`, `llms.txt`, one address that
  should not exist, and DNS lookups for its mail records. They go to that site, not to us.
- **A digest sent to genclass.dev, to get a plan written for the app.** It holds the checks that failed (each with
  its title and at most three short evidence lines, such as a status code, a page title or a file name and line
  number), and six things about the app: its name, framework, address, what its site says it is about (the home
  page's title and description, at most 300 characters), payment provider and host. It holds no source
  code, no file contents, no environment values and no secrets; where a check finds a key in a file, the evidence is
  the kind of key, the file and the line, never the key. The command shows this before the first time it sends it
  for a project, and `--no-model` sends nothing.

We pass the digest to a language model (OpenAI's API) to order the failed checks and word the reasons, to suggest
its own ideas for the app and website designs inspired by real sites (we check that each site it names answers), and
return its answer. We do not store or log the digest. Since 12 November 2026 we keep the last answer for each app of
an account (the ordered checks with their reasons, the ideas and the designs, not the digest), so it can be shown
again once the day's model runs are used up, and in your GenClass report (below); it is replaced by the next answer
and deleted with the account. We also keep how many plans an account asked for on a day, for 3 days, to hold each plan's daily limit.
OpenAI processes the digest under its API terms. Nothing from a digest is used to train GenClass's own model.

## Cluks, the dashboard's helper

Cluks is the helper in your signed-in dashboard on genclass.dev ("Ask Cluks", at the bottom right). Nothing is sent
for it until you ask it something. **When you ask**, your question, the earlier messages of the same conversation (at
most 10), the page you are on, and a summary of your own account go to genclass.dev, which adds the parts of
GenClass's documentation that match your question and passes all of it to a language model (OpenAI's API), then shows
you its answer.

**The summary of your account** is what your dashboard already shows you: your plan and its status (a trial, a
renewal date, a cancellation; never a card or any Stripe id, which GenClass does not have), your apps and the apps of
a team you are in (names, app ids, when they were created and last sent a page, and their counts for the last 7
days under each app's plan), the open app's dashboard numbers when you ask from it (page paths, kinds of problem,
counts and, where its plan has visitor analytics, visits, sources, devices, countries and the names of clicked
elements), your team (how many seats and people, the members' addresses masked like m***@example.com), how often
your reports come, and open requests to move a project (the other side's address masked). It never holds an app's
key, a private dashboard link, your full email address, your account id, another account's data or anything a
visitor typed. A page whose address holds a code (a move or invite link) is sent as your account page.

**Actions.** Cluks can set up a few things for you (create or rename an app, make a coding agent link, ask another
account to take an app, change how often reports come, open a page). Each one is shown to you first, and nothing
happens until you click Approve; then your browser does it through the same route as the dashboard's own button, with
your session.

**What we keep:** we do not store or log your questions, the summary or the answers. We keep one number, how many
questions your account asked on a day, for 3 days, to hold a daily limit. The conversation stays in your browser tab
(its session storage) until you close the tab or start a new chat; an agent link is never kept there. OpenAI
processes what is sent under its API terms, and nothing from it is used to train GenClass's own model.

## Reports and alerts by email

An account with an email address gets a GenClass report about its own apps, by default once a day at 13:00 UTC, and
an alert when GenClass sees something critical on one of them (an endpoint that keeps failing, a page that stopped
working for visitors, an app that stopped reporting, problems that jumped within the hour, and the errors, scheduled
jobs and uptime checks that "Errors, traces, logs and monitoring" describes). On the account's Email
reports page (genclass.dev/account/report), or from the links at the foot of every report, you can get it every hour
(only when something happened), every day, week or month, turn the alerts off, or stop both. Stopping takes one click
and needs no sign-in; most mail apps also show it as Unsubscribe.

A report holds what your apps' dashboards already show you under each app's plan (the counts, the problems by kind and
page, the measured checks, visitor numbers when the plan has them), the GitHub App's reviews of your linked
repositories, new sign-ins, terminals and passkeys on your account, and your last `genclass suggest` answer. Nothing
new is collected for it, and visitors' IP addresses never are: the section on unusual activity reads patterns in the
counts, not addresses. For your apps, the numbers their dashboards show and the report's own list of
problems (titles, counts and page names, never your email, your account id, an app's key or anything a visitor typed)
are sent to OpenAI's API, with the same key as `genclass ask`, so a model can write the short summary at the top; it
is not stored or logged. An alert about errors, jobs or uptime checks has no such summary: nothing of it goes to a
model. The report is sent only to your account's email, through Cloudflare Email Sending, from
report@genclass.dev. We keep, per account, how often you chose and when the last report went out, how many emails it
was sent on a day (for 3 days, to cap them), and when each alert last went out per app (7 days), so an alert is sent
once a day at most.

## Where it goes and how long we keep it

Data is sent to our collector on Cloudflare and stored in Cloudflare R2. It is deleted automatically after
**90 days**; dashboard data is deleted after 90 days too (visit records 90 days after the visit started; an app's
errors, traces, logs and the rest of what "Errors, traces, logs and monitoring" lists, for the times given there). Only GenClass maintainers can access the stored data, and
the owner of a website's dashboard link can see that website's dashboard. Cloudflare processes it on our behalf. What
the GitHub App stores is kept in the same Cloudflare account, for the times given in its section above.

## How to turn it off

- Developers: `GenClass.init({ telemetry: false })`.
- Anyone: add `?genclass=no-telemetry` to the page URL, or run
  `localStorage.setItem("genclass.telemetry", "off")` in the browser console.
- Browsers that send the **Global Privacy Control** signal are never collected.

## Your rights

Because we do not keep IP addresses, and the diagnostics are not tied to any account, we usually cannot tell which
diagnostics came from you. For a genclass.dev account, we can show or delete everything listed under "Accounts on
genclass.dev". If you have a
question or request (access, deletion or objection), contact mehar@genclass.dev and we will do what we can. You
can also contact your local data protection authority.

## For developers using GenClass

The data comes from your users' browsers. Depending on where you operate, you may need to mention GenClass in your
own privacy policy, or keep `telemetry: false` until your users consent to analytics. Full technical details are in
[TELEMETRY.md](https://github.com/genclass-dev/GenClass/blob/main/packages/runtime/TELEMETRY.md).

## Changes

We will update this page and the CHANGELOG when we change what we collect or how long we keep it.
