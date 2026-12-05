// The process's one Session, Store and CluksModel (Swift: GenClassApp's @State session, store and cluks, and Root's
// onChange), held by GenClassApplication so a recreated activity (a theme or text size change) finds the same ones.
//
// Invariants:
// - Made once per process, on the main thread, by the first MainActivity.onCreate (a debug build reads its host from
//   the launch intent). `scope` is the process's main-thread scope: the Session, the Store and Cluks run there.
// - When the person changes (signed in, signed out, the sample app; not on the first value), the Store and Cluks are
//   reset: nothing of the last person stays on screen. The Store's reset moves Store.generation on, and the main view's
//   first refresh is keyed on it (`refreshOnce`, Swift: MainView's `.task(id: store.generation)`).
// - Holds no account data of its own and logs nothing.

package dev.genclass.app

import android.content.Context
import android.content.Intent
import androidx.compose.runtime.snapshotFlow
import dev.genclass.app.core.Session
import dev.genclass.app.core.Store
import dev.genclass.app.features.cluks.CluksModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch

class AppModel(context: Context, intent: Intent?, val scope: CoroutineScope) {
    val session = Session(context, intent, scope)
    val store = Store(session, scope)
    val cluks = CluksModel(session, store, scope)

    /** the Store.generation the last first refresh was asked for (not observed: it only stops a repeat) */
    private var refreshedFor = -1

    init {
        scope.launch {
            snapshotFlow { session.state }.drop(1).collect {
                // another person, or nobody: nothing of the last one stays on screen
                store.reset()
                cluks.reset()
            }
        }
    }

    /**
     * The main view's first refresh for this person (Swift: MainView's `.task(id: store.generation)`): once per
     * Store.generation, in the process's scope, so a recreated activity neither cancels it half way nor asks again.
     */
    fun refreshOnce() {
        val generation = store.generation
        if (refreshedFor == generation) return
        refreshedFor = generation
        scope.launch { store.refresh() }
    }
}
