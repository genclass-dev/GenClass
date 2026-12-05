// The app's process: the kinds' words, the one Session and Store (AppModel), and what happens when the app goes to the
// background and comes back. The app is a client of genclass.dev's API (core/Api.kt); it observes nothing on the phone
// and sends nothing about it. The port of apps/ios/GenClass/App/GenClassApp.swift's process part.
//
// Invariants:
// - Going to the background keeps the numbers on screen for the next launch (Store.persist).
// - Coming back to the front after being away refreshes what is old (Store.resume: everything when the numbers are
//   over a minute old, else only who is on the current app's site now), so a count from before the phone was put away
//   is never shown as now. A launch is not a coming back: the main view's own first refresh covers it.
// - `scope` runs on the main thread and lasts as long as the process (the Session's and the Store's).

package dev.genclass.app

import android.app.Application
import android.content.Intent
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.ProcessLifecycleOwner
import dev.genclass.app.core.Kinds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class GenClassApplication : Application() {
    /** the process's main-thread scope: the Session's and the Store's loads, and work that outlives a screen */
    val scope: CoroutineScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private var model: AppModel? = null

    /** the app went to the background since it was last in front */
    private var away = false

    override fun onCreate() {
        super.onCreate()
        Kinds.init(this)
        ProcessLifecycleOwner.get().lifecycle.addObserver(
            LifecycleEventObserver { _, event ->
                val store = model?.store ?: return@LifecycleEventObserver
                when (event) {
                    Lifecycle.Event.ON_STOP -> {
                        store.persist()
                        away = true
                    }
                    Lifecycle.Event.ON_START -> if (away) {
                        away = false
                        scope.launch { store.resume() }
                    }
                    else -> Unit
                }
            },
        )
    }

    /** The process's Session and Store, made on the first call (MainActivity.onCreate, with its launch intent). */
    fun model(intent: Intent?): AppModel = model ?: AppModel(this, intent, scope).also { model = it }
}
