# GenClass for Apple apps

Crashes, freezes, failed requests and caught errors from iPhone, iPad, Mac, Apple TV and Vision apps, in the same
GenClass project as the rest of your app. A crash comes with the function, the file and the line, what the person did
before it, and a prompt for your coding agent.

**Not released yet.** It lives in this folder and is not in any registry. It has run in the iPhone simulator and on a
Mac; it has not run on a physical iPhone, an Apple TV or a Vision Pro.

## Add it

1. In Xcode choose File, Add Package Dependencies, and add this folder.
2. Start it first thing, with your project key:

```swift
import GenClass
import SwiftUI

@main
struct HarborApp: App {
  init() { GenClass.start(key: "gc_...") }
  var body: some Scene { WindowGroup { ContentView() } }
}
```

3. When you make a release build, send its line numbers from the project's folder:

```bash
npx genclass symbols
```

It reads the newest archive Xcode made (or the build you name) and sends function names, file paths and line numbers,
never your source. Send them before people use the build: a crash that arrives first is still explained when you open
it, but stays under its unexplained name in the list. In CI, set `GENCLASS_SECRET_KEY`.

To see it work, call `GenClass.testCrash()` without the debugger attached, then open the app again.

## What it does by itself

| | |
|---|---|
| Crashes | A missing value, an index out of range, bad memory, stack overflow, `fatalError`, uncaught exceptions, on any thread. Sent the next time the app opens. An app that crashes within 10 seconds of opening sends its last crash first, for at most 2 seconds. |
| Freezes | The main thread busy for more than 2 seconds, with what it was doing. |
| Failed requests | A `URLSession` request answered with 500 or above, with the server's own trace when the server runs GenClass. |
| Screens | UIKit screens by name, as the steps before an error. In SwiftUI, name them: `.genclassScreen("Bookings")`. |
| Sessions | How many ended in a crash, for each version. |

And when you ask:

```swift
do { try save() } catch { GenClass.report(error) }
GenClass.log("clinic is full", level: .warning, ["open": 0])
GenClass.count("bookings")
let times = await GenClass.measure("Find a time") { await clinic.times() }
```

## What it does not do

- It holds, changes and repairs nothing in your app. It only watches. No header is added to your requests.
- It never sees crashes the system causes without a signal, such as an app ended for using too much memory. It reports
  one as likely when the system had warned the app and the same version was on screen.
- It does not record the screen, what people type, or request and response bodies. Of a request it keeps the method, the
  host and the path, with the parts that look like an id left out.
- In messages it leaves out, on the device, everything in quotes, e-mail and web addresses, tokens, long numbers and
  home folders, because an error often repeats what somebody typed. Beyond that, your own messages, log values and
  screen names are sent as you wrote them: keep names out of them.

## What it costs

Measured on 2026-12-29 with the example app, a release build in the iPhone 18 Pro simulator on this Mac:

- 0.3 MB in the app (77,568 bytes without it, 388,000 with it, both stripped).
- 1.5 to 2.7 ms when the app opens (four starts).
- No other package. Nothing is sent while a crash is happening; the report is written to a file made beforehand.

## Options

```swift
var o = GenClass.Options()
o.environment = "staging"
o.sampleRate = 0.1      // share of timings that are kept
o.requests = false      // do not watch URLSession
o.hangSeconds = 0       // do not watch for freezes
GenClass.start(key: "gc_...", options: o)
```

The key can also be `GenClassKey` in Info.plist. `GenClass.stop()` ends everything and removes the crash handler.

## Try it, test it

```bash
node sdks/apple/Example/serve.mjs     # a clinic's server and a GenClass collector, both on this Mac
```

Then `xcodegen` in `Example/`, open the project and run it: confirm a booking, export the week, save a card.

```bash
swift test --package-path sdks/apple  # a real program crashes in every way there is; a Mac with Xcode
```

```bash
node sdks/apple/test/e2e.mjs          # a stripped release build, its symbols, and what the collector makes of it
```
