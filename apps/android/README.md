# GenClass for Android

The GenClass dashboard as a native Android app, the same app as `apps/ios`: one app at a time (the one you pick, else
your most used one), what is going on with it at a glance, who is on the site right now, its problems, and Cluks to
ask about it in plain words.

| tab | what it shows |
|---|---|
| Overview | The current app's dashboard: its status word (Healthy, Minor issues, Needs attention, Serious, Critical), page loads, problems and how many GenClass fixed live, what needs attention first and its chart, for 24 hours, 7 or 30 days, and its parts: Overview, Problems, Visitors, Visits, Speed, Agent. With more than one app, the app's name at the top switches between them. |
| Live | Who is on the current app's site now and what each visitor is doing, asked for every 5 seconds while the tab is in front. Opening a visit shows it as a story, a line per thing the visitor did, with what went wrong. |
| Cluks | The button in the middle of the bar. A chat about the current app, answered from its own numbers. |
| Problems | The current app's problems, the most frequent first, each with what it means and how it is usually fixed. |
| Account | Who is signed in, the plan (a team's plan for a team member) and what it covers, signing out. Paying happens on genclass.dev. |

Picking an app at the top of Overview, Live, Problems or Cluks changes it for all of them. Until one is picked, the
app is the account's most used one (the most page loads).

## How it works

The same as the iPhone app (`apps/ios/README.md`): a client of genclass.dev's API for the genclass command, with no
server change. Sign-in is the command's device sign-in: the app asks for a code, opens the approval page in a Custom
Tab, where the person signs in the way the site offers and approves the code, and the app collects its session. The
numbers come from `/api/cli/*`; "See a sample app" shows genclass.dev's public sample, labelled simulated.

What it keeps on the phone: the session, encrypted with a key in the Android Keystore (this device only, never backed
up), and the last answers it showed in the app's cache folder. Both are deleted on sign-out. Nothing asked of Cluks
is stored, and nothing is logged.

`app/src/main/java/dev/genclass/app/` has `core/` (the API client, models, session, store; the Swift `Core/` file for
file), `ui/` (theme, the mark, shared components) and `features/` (one folder per screen). Each file's header names
what it ports and its rules.

## Build and run

JDK 21 and the Android SDK (platform 37.2, build tools 37). On a Mac without Android Studio:

```bash
brew install openjdk@21
brew install --cask android-commandlinetools
```

Then install the SDK packages and accept Google's SDK licence (read it first: `sdkmanager --licenses` shows it):

```bash
sdkmanager --sdk_root="$HOME/Library/Android/sdk" "platform-tools" "platforms;android-37.2" "build-tools;37.0.0" "emulator" "system-images;android-37.0;google_apis;arm64-v8a"
```

`local.properties` (not committed) says where the SDK is: `sdk.dir=/Users/<you>/Library/Android/sdk`. Android
Studio writes it for you.

```bash
cd apps/android
./gradlew assembleDebug testDebugUnitTest
```

The unit tests (`app/src/test`) run on the JVM, read the same sample fixtures as the iPhone tests and hold the same
numbers. A debug build is `dev.genclass.app.debug`, so it sits next to a release build on the same phone.

## Run against a local collector

Start the local collector and the test data as in `apps/ios/README.md` (wrangler dev on 8798, `apps/ios/dev/seed.mjs`,
and `apps/ios/dev/ask-stub.mjs` on 8799 for Cluks answers). Then, with an emulator or a phone on USB:

```bash
adb reverse tcp:8799 tcp:8799
adb install -r app/build/outputs/apk/debug/app-debug.apk
adb shell am start -S -n dev.genclass.app.debug/dev.genclass.app.MainActivity --es GCHost http://localhost:8799
```

A debug build talks to the host given as `GCHost` (and remembers it); a release build always talks to genclass.dev.
Plain HTTP is allowed in a debug build to this machine only (`src/debug/res/xml/network_security_config.xml`). Tap
Sign in and approve the code it shows as the test account: `node apps/ios/dev/seed.mjs --approve ABCD-EFGH`.

## Signing and Google Play

A debug build is signed with the SDK's debug key. A Play release needs an upload key and a Google Play developer
account for GenClass, Inc.; neither is set up. `./gradlew bundleRelease` makes the bundle once a signing config is
added to `app/build.gradle.kts`.

## What needs a server change

The same as the iPhone app: Cluks as an account-wide agent, Live as a picture, and the approval page's "terminal"
wording. Sign in with Google already works through the site's own page.
