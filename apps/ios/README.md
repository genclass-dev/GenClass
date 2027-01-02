# GenClass for iPhone

The GenClass dashboard as a native iPhone app, about one app at a time: how it is doing, who is on its site right now,
its problems, and Cluks to ask about it in plain words.

| tab | what it shows |
|---|---|
| Overview | The current app's dashboard, with its name (the app switcher) at the top: its status word (Healthy, Minor issues, Needs attention, Serious, Critical), page loads, problems, how many GenClass fixed live, what needs attention first and its chart, for 24 hours, 7 or 30 days, with the dashboard's parts: Overview, Problems, Visitors, Visits, Speed, Agent. |
| Live | Who is on the current app's site now and what each visitor is doing, asked for every 5 seconds while the tab is in front; the tab's badge counts the current app's visitors. Opening a visit shows it as a story, a line per thing the visitor did, with what went wrong. |
| Cluks | The button in the middle of the bar. A chat about the current app, answered from its own numbers; each app keeps its own conversation. |
| Problems | The current app's problems by kind, the most frequent first, each with the pages it happened on, what it means and how it is usually fixed. |
| Account | Who is signed in, the plan and what it covers, the team, signing out. Paying happens on genclass.dev. |

Every tab is about the current app: the account's most used app (the most page loads in the overview's period, decided
once when the apps first load after signing in) until another one is picked. A new period, a pull or coming back to
the phone never changes it. With more than one app, the app's name at the top of Overview, Live, Problems and Cluks is
a menu of them (with one app it is just the name): picking one changes all four together, closes a visit of the app
before that is open in any tab, and is kept until sign-out. When the picked app leaves the account, the most used one
is current again. Nothing adds numbers up across apps, and there is no list or summary of apps.

## How it works

It is a client of genclass.dev's existing API for the genclass command, with no server change:

- Sign-in is the command's device sign-in. The app asks for a code (`POST /api/device/code`), opens the approval page
  in the system's sign-in sheet (`ASWebAuthenticationSession`), where the person signs in the way the site offers
  (Google, GitHub, email, passkey) and approves the code, and the app collects its session (`POST /api/device/token`).
  Sign out ends that session on the server (`DELETE /api/account/sessions/current`).
- The numbers come from `GET /api/cli/overview`, `/api/cli/app`, `/api/cli/account`; Live from `/api/cli/watch` and
  `/api/cli/watch/story`; page speed from `/api/cli/watch/heat`; Cluks from `POST /api/cli/ask`. The same plan rules
  apply as on the dashboard.
- Without an account, "See a sample app" shows genclass.dev's public sample dashboard (`/api/projects/sample`),
  labelled as simulated data.

What it keeps on the phone: the session in the Keychain (this device only), and the last answers it showed in the
app's caches folder so it opens on them and refreshes behind. Both are deleted on sign-out. Nothing asked of Cluks is
stored, and nothing is logged.

## Build and run

Xcode 16 or later (built and tested with Xcode 27.2, iOS 27.2 SDK; the app runs on iOS 17 and later).

```bash
brew install xcodegen
cd apps/ios
xcodegen generate
open GenClass.xcodeproj
```

`project.yml` is the project's source of truth and `GenClass.xcodeproj` is its output, committed so the app opens
without XcodeGen. Run `xcodegen generate` after adding or removing a file.

From the command line:

```bash
cd apps/ios
xcodebuild build -project GenClass.xcodeproj -scheme GenClass -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath build
xcodebuild test -project GenClass.xcodeproj -scheme GenClass -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -derivedDataPath build
```

Name any simulator you have (`xcrun simctl list devices available`).

## Run against a local collector

A debug build talks to the collector named by the launch argument `-GCHost` instead of genclass.dev (a release build
always talks to genclass.dev). With a local `wrangler dev` and test data, nothing touches the real site:

1. Start the collector with every plan open (`PLAN_GATES=open` in `telemetry-worker/.dev.vars`) and a local database:

   ```bash
   cd telemetry-worker
   npx wrangler@4 d1 migrations apply genclass-dashboard --local --persist-to /tmp/genclass-ios-d1
   npx wrangler@4 dev --local --ip 127.0.0.1 --port 8798 --persist-to /tmp/genclass-ios-d1
   ```

2. Fill it with a test account and two apps, and keep two visitors live (`dev/README.md` has the details):

   ```bash
   node apps/ios/dev/seed.mjs --live 20
   ```

3. Launch the app with `-GCHost http://localhost:8798` (Xcode: Product > Scheme > Edit Scheme > Run > Arguments, or
   `xcrun simctl launch booted dev.genclass.app -GCHost http://localhost:8798`), tap Sign in, then approve the code
   the app shows:

   ```bash
   node apps/ios/dev/seed.mjs --approve ABCD-EFGH
   ```

A local collector has no model, so Cluks says it is not set up there. To see the chat with answers, put
`dev/ask-stub.mjs` in front of the collector (`node apps/ios/dev/ask-stub.mjs`, port 8799) and launch with
`-GCHost http://localhost:8799`; its answers are fixed texts and say so.

## Signing and a real iPhone

The simulator needs no signing. A real iPhone, TestFlight and the App Store need the company's paid Apple Developer
team: add that Apple ID in Xcode (Settings > Accounts), then put the team's 10-character Team ID in
`Config/Signing.xcconfig` (`DEVELOPMENT_TEAM = ...`). Nothing else in the project changes. The bundle id is
`dev.genclass.app`; `dev/icon.swift` draws the app icon.

## What needs a server change

These are limits of the API the app uses today, not of the app:

- **Sign in with Apple.** genclass.dev offers Google, GitHub, email and passkeys; Apple needs the site to support it
  (and the paid team's Sign in with Apple capability). The App Store asks for it when an app offers other third-party
  sign-ins, so this comes before a store release.
- **Cluks as an agent.** On the phone Cluks answers questions about one app from its numbers (`/api/cli/ask`). The
  dashboard's Cluks (account-wide, proposes actions) answers only browser sessions (`/api/cluks`); opening it to the
  app's session needs a server change.
- **Live as a picture.** The command's session gets who is on the site and each visit as a story, not the recording's
  frames or the live socket, so the phone tells a visit in lines and opens the recording on genclass.dev.
- **The approval page's words.** It is the command's page, so it says "command line" and "terminal", and names an
  unknown client. A line for the phone app there would read better.
