// What the screens read from the composition, as the iPhone's views read the environment: the Session (who is using
// the app), the Store (what the screens show), the process's main-thread scope, whether a screen's tab is the one in
// front, and whether the app itself is. MainActivity and the shell (AppShell.kt) provide them.
//
// Invariants:
// - One Session and one Store per process (AppModel.kt); a screen reads them here and never makes its own.
// - LocalAppScope is the scope the Session and the Store run in: main thread, as long as the process. A screen
//   launches there what must not stop when the screen goes away (Swift's `Task { }` from a button: "Try again"); a
//   load the screen waits for itself runs in the screen's own scope (LaunchedEffect, rememberCoroutineScope).
// - The shell keeps every opened tab, and the first page under a visit, alive and unseen (Swift's ZStack and
//   NavigationStack): LocalTabInFront is true only for the page on screen in the tab on screen, so what asks the server
//   on its own (a live visit, the page timings) asks only there (Swift: `tabInFront`, and `.task` ending on disappear).

package dev.genclass.app.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import dev.genclass.app.core.Session
import dev.genclass.app.core.Store
import kotlinx.coroutines.CoroutineScope

/** The app's Session (Swift: `@Environment(Session.self)`). */
val LocalSession = staticCompositionLocalOf<Session> { error("No Session: provide LocalSession (MainActivity does)") }

/** The app's Store (Swift: `@Environment(Store.self)`). */
val LocalStore = staticCompositionLocalOf<Store> { error("No Store: provide LocalStore (MainActivity does)") }

/** The process's main-thread scope, where the Session and the Store run. */
val LocalAppScope = staticCompositionLocalOf<CoroutineScope> { error("No app scope: provide LocalAppScope (MainActivity does)") }

/**
 * Whether the page a composable is on is the one on screen: its tab is in front and nothing is opened over it in that
 * tab (Swift's `@Environment(\.tabInFront)`, with SwiftUI's `.task` ending when a page is covered). True when nothing
 * sets it (the Cluks sheet, previews). Read it, with `isAppInFront()`, before asking the server on a timer.
 */
val LocalTabInFront = compositionLocalOf { true }

/**
 * Whether the app is in front and in use (Swift: `scenePhase == .active`): the activity is resumed. Read in
 * composition, so a LaunchedEffect keyed on it stops when the app goes to the background and starts again when it
 * comes back. A sheet or a menu over the app does not count as leaving it.
 */
@Composable
fun isAppInFront(): Boolean {
    val state by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    return state.isAtLeast(Lifecycle.State.RESUMED)
}
