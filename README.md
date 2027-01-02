<p align="center">
  <a href="https://genclass.dev/?src=github"><img src="docs/media/icon.png" width="80" alt="GenClass"></a>
</p>

<h1 align="center">GenClass</h1>

<p align="center">
  <b>Fix bugs as they happen, in your user's browser.</b><br>
  One open-source script for your web app. It catches double charges, failed requests and race conditions<br>
  while people use your app. Turn fixing on, and it fixes the ones it is sure of.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@genclass/runtime"><img src="https://img.shields.io/npm/v/@genclass/runtime/latest?label=npm" alt="npm version"></a>
  <a href="https://github.com/genclass-dev/GenClass/actions/workflows/ci.yml"><img src="https://github.com/genclass-dev/GenClass/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue" alt="Apache-2.0"></a>
</p>

<p align="center">
  <a href="https://genclass.dev/playground?src=github"><b>Break the demo app</b></a> ·
  <a href="https://genclass.dev/docs?src=github">Docs</a> ·
  <a href="https://genclass.dev/?src=github">Website</a> ·
  <a href="https://discord.gg/KyKbg6HR76">Discord</a>
</p>

<a href="https://genclass.dev/playground?src=github"><img src="docs/media/charged-twice.gif" width="100%" alt="A ticket shop. Pay is pressed twice and the server takes $992 for tickets that cost $496, with no error thrown. The same clicks are played again with GenClass on: it says Duplicate, 99% sure, ignores the extra press, and the customer is charged once."></a>

<p align="center"><sub>The same clicks twice: first without GenClass, then with GenClass in <code>guard</code> mode. By default it only
reports. The shop is pretend, GenClass is real.
<a href="https://genclass.dev/playground?src=github">Try it in your browser</a>, there is nothing to install.</sub></p>

<a id="install"></a>

## Quick start

Run one of these in your web app's folder:

```bash
npx genclass                             # free account and dashboard, with visitor analytics and visit replay
npx @genclass/runtime init --no-token    # no account: shows you the change, asks, then adds it
```

At first it only reports, in the browser's console and in your dashboard if you have one. To turn fixing on, run this and publish
your app again:

```bash
npx @genclass/runtime init --mode guard
```

- **Plain HTML site?** Put this first in `<head>` instead:
  `<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0"></script>`. Add `data-mode="guard"` to the tag to turn
  fixing on, and delete the tag to remove GenClass.
- **Building with a coding agent?** Tell it to run `npx genclass status --json` and then `npx genclass setup --yes`. It
  gives you a link so that you can approve the sign-in, and turns on the same things as the first command.
- **Dashboard still empty?** It fills up once people open your live site.
- **Want it gone?** `npx genclass remove`, or `npx @genclass/runtime remove` if you went without an account.

It works with React, Next.js, Vue, SvelteKit, Angular, Solid and plain HTML
([tested in Chromium](docs/runtime/RESULTS.md#framework-apps-compat-react-nextjs-vue-sveltekit-angular-solid-and-plain-html-5-seeds-never-used-for-training)).
Every other way to install it is in the [install guide](docs/runtime/INSTALL.md).

<a id="where-it-runs"></a>**It needs a web page to run in.** That includes web apps packaged with Capacitor, Tauri or Electron. Native
mobile and desktop apps, servers and scripts don't work yet ([details](docs/runtime/OVERVIEW.md#where-it-runs)).

<a id="measured-results"></a><a id="what-it-finds-measured"></a>

## What it catches, and how well

| Bug | What your user sees | How GenClass does today |
|---|---|---|
| Double submit | They pressed Pay twice, so they paid twice | **What it's best at.** With fixing on, it stopped 70 of 70 double orders in test apps (six frameworks and plain HTML) and changed none of the 439 correct runs. In a harder test it held back 59% of the accidental second presses, and 3% of the ones that were meant (6 of 176). Presses more than 0.3 seconds apart always count as meant. Of all repeated requests, second press or not, it names only 21% |
| Failed and slow requests | The page gave up when the server had a bad moment | Names 83% of the requests that keep failing, 56% of those that fail for a moment and 97% of the slow ones. `heal` retries failed ones when that's safe, and rarely helps a slow one |
| Old answer on top of a new one | They searched for "mint" and got the results for "mi" | Hard to see from inside the page: it names only 6% of them. Your [coding agent](#have-your-coding-agent-fix-it-for-good) can find these with it |
| Uncaught error | Something broke | You get the error with the click and the request that came before it |
| Frozen page, unreadable text | A closed popup left the page ignoring every click, or a button is white on white | Measured checks, on your own machine by default. `visual: true` turns them on for your live site ([how they work](docs/runtime/VISUAL.md)) |

We also played 910 visits to 35 small apps it had never seen, 24 of them written by us for this test. Of the 511 visits that
went wrong, `heal` put 21 right and `guard` 8. Of the 399 that were fine, `heal` broke 4 and `guard` 3. It finds more than it
fixes: over 1,384 visits it named 53% of the problems, was right 88% of the time when it did, and gave 1.2 false names in 100
visits. All of that was in Chromium, and [every number we've measured](docs/runtime/RESULTS.md) is public, good or bad.

To see it on your own computer, clone this repository and run `node examples/serve.mjs`. That starts
[two small pages with a bug each](examples/README.md), and there's nothing to install.

## Have your coding agent fix it for good

GenClass gives Claude Code, Cursor and other agents the exact order of events behind a bug. The agent can replay that
order, fix the code, replay it again to prove the fix, and write a Playwright test so the bug stays gone. It's the best way
to catch old answers that land late. In two small apps we wrote for the test it found the planted one in 32 of 32 runs, with 0
false alarms in 36. On four real apps it raised a false alarm in 24 of 466 correct runs.

```bash
claude mcp add genclass -- npx -y @genclass/mcp@0.2.8
npx @genclass/runtime init --agent-link    # after the quick start: a few lines that only run in development
```

![Claude Code is told that a colour search sometimes shows the wrong colours. It finds the stale response with GenClass, edits the code, replays the same order to prove the fix, and the search shows the right colours.](docs/media/claude-code.gif)

<sub>A real Claude Code session on a demo store, with the waiting cut out. Other agents and the full setup are in
[`@genclass/mcp`](packages/mcp#readme).</sub>

## See what your users saw

Live Watch (beta) shows the open screens on your site all at once, and replays any visit it recorded. What people type is shown as dots.

![A wall of live screens from an online store: phones, tablets and desktops, each with its own pointer moving.](docs/media/live-watch.gif)

<sub>A real store with 30 scripted visitors.</sub>

## What it sends

Your live site sends us (genclass.dev) anonymous diagnostics unless you turn them off, with or without an account: what GenClass
decided, counts, your site's name and the page's path, the device type and the country. No text from the page. We use them to make
it better. `npx @genclass/runtime init --no-telemetry` turns that off (`data-telemetry="off"` on a script tag), and your dashboard
with it. Nothing is sent from `localhost`.

The guided setup also turns on two things. To leave them out, start with `npx genclass setup --no-analytics --no-watch`. If you're
already set up, run `npx genclass analytics off` and `npx genclass live off`, then publish again.

- **Visitor analytics:** page views, scrolling and clicks, with no cookies. In the EU, the EEA and the UK, ask your visitors first.
- **Live Watch:** a replay of each visit, with the page's text and the visitor's city. Say so in your privacy page. Visits from the
  EU, the EEA, the UK, Switzerland and Quebec are not recorded.

[TELEMETRY.md](packages/runtime/TELEMETRY.md) lists every field.

## Is it safe to add to my app?

| Mode | What it does |
|---|---|
| `observe` (default) | Reports what it finds and changes nothing |
| `guard` | Ignores an accidental second press, shares one answer between repeated requests and drops old answers, when it is sure |
| `heal` (experimental) | Also retries failed requests, asks a slow one a second time and serves cached answers |

- **In `observe` your app stays as it was.** So did all 416 correct pages in our lab. In `guard` and `heal` 11 of those got worse,
  all of them pages where two login renewals run at the same moment.
- **For payments and sign-in, let it only watch.** That's what [we recommend](packages/runtime/INTERCEPTION.md#money-and-identity-flows):
  `requests: { protect: ["preset:payments", "preset:auth"] }`. It then won't stop a double press there either, so keep an
  idempotency key on your server.
- **It decides on the device.** GenClass 1 is a small network that comes with the package, about 0.4 MB compressed, and it
  answers in about 0.2 ms (the first answers on a page take a few milliseconds). Nothing is sent anywhere to make a decision.
  It has to load first, so on someone's very first visit it can miss what goes wrong in the first second or so. The script itself is about 110 KB with gzip.
- **Every fix is logged in plain English** with the evidence, and reversible actions can be undone.
- **You can switch it off** on any page with `?genclass=off`.

<a id="how-genclass-compares"></a>

### Do I still need Sentry?

Yes, use them together. Sentry collects the errors your code throws. A double charge or a stale result usually throws
nothing, so GenClass looks for those inside the page. From your dashboard you can
[send the likely ones to Sentry](docs/runtime/SINKS.md#can-genclass-send-findings-to-sentry-posthog-or-datadog), Datadog,
PostHog or Slack.

## Help and contributing

Ask anything on [Discord](https://discord.gg/KyKbg6HR76) or in
[Discussions](https://github.com/genclass-dev/GenClass/discussions). If GenClass reported something that wasn't a bug,
please [tell us](https://github.com/genclass-dev/GenClass/issues/new/choose), because those reports are how it gets better.
To change the code, start with [CONTRIBUTING.md](CONTRIBUTING.md).

GenClass is made by [Mehar and Karan Khanna](https://genclass.dev/founders?src=github). If it caught something in your app, a star helps other people find it.

**More:** [Everything in one page](docs/runtime/OVERVIEW.md) · [API](docs/runtime/API.md) ·
[Playwright and pull requests](docs/github-app/README.md) · [What it hooks into](packages/runtime/INTERCEPTION.md) ·
[Security](SECURITY.md) · [FAQ](FAQ.md) · [Changelog](packages/runtime/CHANGELOG.md) · [Plans](https://genclass.dev/pricing?src=github)

[Apache-2.0](LICENSE)
