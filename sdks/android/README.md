# GenClass for Android apps

Crashes, freezes, failed requests and caught errors from Android apps, in the same GenClass project as the rest of your
app. A crash comes with the function, the file and the line, what the person did before it, and a prompt for your
coding agent.

**Not released yet.** It lives in this folder and is not in any registry. It has run in the Android 17 emulator; it has
not run on a physical phone or on an older Android.

genclass.dev does not take these reports yet either. To try it today, use the collector in this repository as its
endpoint ("Try it, test it" below), and run the `symbols` command from this repository too.

## Add it

It needs Android 6 or later (`minSdk 23`) and adds the `INTERNET` permission.

1. Until it is released, build it once in this folder with `./gradlew :genclass:assembleRelease`, and copy
   `genclass/build/outputs/aar/genclass-release.aar` into your app's `libs` folder. Then, in the app's
   `build.gradle.kts`:

```kotlin
implementation(files("libs/genclass-release.aar"))
```

   In a library module that calls GenClass, use `compileOnly(files(...))`, and keep `implementation` in the app.

2. Name your project key in `AndroidManifest.xml`, inside `<application>`:

```xml
<meta-data android:name="dev.genclass.key" android:value="gc_..." />
```

That is all: it starts before your own code does. Without a key it does nothing, and a debug build says so in Logcat.

3. When you make a release build, send its names from the project's folder:

```bash
npx genclass symbols
```

A release build has other names for your classes and functions, and Gradle keeps the real ones in `mapping.txt`. This
sends those names, file paths and line numbers, never your source. Send them before people use the build: a crash that
arrives first is readable when you open it, but stays under the build's names in the list. In CI, set
`GENCLASS_SECRET_KEY`. A build with `isMinifyEnabled = false` keeps its names and needs nothing.

To see it work, call `GenClass.testCrash()` in a debug build, then open the app again. `GenClass.testCrash(true)` also
crashes a release build: use it once, to see that its names arrived.

## What it does by itself

| | |
|---|---|
| Crashes | Every uncaught exception, on any thread, out of memory and endless recursion included. Sent the next time the app opens. An app that crashes within 10 seconds of opening sends its last crash first, for at most 2 seconds. |
| Freezes | The main thread busy for more than 2 seconds, with what it was doing, also when Android or the person then closed the app. |
| What the app cannot see itself | From Android 11, how the last run ended: a crash in native code (its reason and native stack from Android 12), a freeze Android ended, memory that ran out while the app was on screen. |
| Screens | Activities by name, as the steps before an error. In Compose, name them: `GenClass.screen("Bookings")`. |
| Sessions | How many times the app was opened, and how many of those ended in a crash, for each version. A start in the background is not counted. |

Failed requests need one line where you make your OkHttp client (Retrofit, Coil and Ktor can use the same one). A
request answered with 500 or above is reported, with the server's own trace when the server runs GenClass. Its time
ends when the answer begins. It needs OkHttp 3.9 or later:

```kotlin
OkHttpClient.Builder().addInterceptor(GenClassRequests()).build()
```

And when you ask:

```kotlin
try { save() } catch (e: IOException) { GenClass.report(e) }
GenClass.log("clinic is full", GenClass.Level.WARNING, mapOf("open" to 0))
GenClass.count("bookings")
val times = GenClass.measure("Find a time") { clinic.times() }
```

Work that suspends does not fit in `measure`. Time it from start to end:

```kotlin
val t = GenClass.begin("Find a time")
try { clinic.times() } catch (e: Throwable) { t.failed(); throw e } finally { t.close() }
```

## What it does not do

- It holds, changes and repairs nothing in your app. It only watches. No header is added to your requests, and a crash
  handler that was there before is still called.
- It does not record the screen, what people type, or request and response bodies. Of a request it keeps the method, the
  host and the path, with the parts that look like an id left out. A name in plain letters, as in `/users/jane-smith`,
  cannot be told from the name of a page: it is kept.
- In messages it leaves out, on the device, everything in quotes (but one word after `class`, `library` or `of type`),
  e-mail, web and network addresses, sign-in tokens, what follows words like `password:` or `api key:`, long numbers and
  the app's own folders, because an error often repeats what somebody typed. A key without such a word before it is not known for one,
  and your own messages, log values and screen names are sent as you wrote them: keep names out of them.
- It does not note taps.
- What happens before a phone is unlocked for the first time after a restart is not recorded.
- It sends the same error at most ten times a minute.
- It starts by itself only in the app's main process. For another process, call `GenClass.start` in
  `Application.onCreate`.
- It gives no names to an app's own C and C++ code: a crash there shows what Android could read.
- It cannot tell a slow app from a slow phone. A freeze that shows none of your code was most likely the phone's.
- On Android 6 to 10 a freeze that Android closed, and memory that ran out, are told from what the app last wrote down.
  A native crash there only counts as a session that ended badly.

## What it costs

Measured on 2026-12-29 with the example app, its release build in the Android 17 emulator on this Mac:

- 26 KB of code in the app after R8.
- 0.8 ms of work when the app opens (median of 20 opens, 5.7 ms at most). On the clock it was 1.3 ms, and twice more
  than 10 ms on a machine that was busy with other things.
- No other package. A crash is written to a file by the thread that crashed, and sent when the app opens again.

## Options

In the manifest, next to the key: `dev.genclass.environment`, `dev.genclass.service`, `dev.genclass.endpoint`, and
`dev.genclass.debug` set to `true` to see in Logcat what is sent. For the rest, leave the key out of the manifest and
start it first thing in `Application.onCreate`:

```kotlin
GenClass.start(this, "gc_...", GenClass.Options().apply {
  sampleRate = 0.1       // share of timings that are kept
  freezeSeconds = 0.0    // do not watch for freezes
  screens = false        // do not note which activities were shown
})
```

`GenClass.stop()` ends everything and removes the crash handler.

## Try it, test it

```bash
node sdks/apple/Example/serve.mjs     # a clinic's server and a GenClass collector, both on this machine
```

Then, with an emulator running, `adb reverse tcp:8798 tcp:8798` and `./gradlew :harbor:installRelease`: confirm a
booking, export the week, open a booking and save its card.

```bash
./gradlew :genclass:testDebugUnitTest :genclass:lintDebug
```

```bash
node sdks/android/test/e2e.mjs        # the renamed release build, its names, every way to crash and freeze
```

How R8's names are read back was compared with Google's own `retrace` tool on 2026-12-29: 167,019 stacks from two
release builds, 99.4% the same. For most of the rest Google's tool prints no function and this one does.
