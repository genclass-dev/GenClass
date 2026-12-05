// The app's one activity: the theme, the Session, the Store and Cluks for the screens (LocalSession, LocalStore,
// LocalAppScope, LocalCluks), edge to edge, and the shell (AppShell.kt): the sign-in, or the tabs.
//
// Invariants:
// - The Session, the Store and Cluks are the process's (GenClassApplication.model): a recreated activity shows the same
//   ones, and nothing here makes its own.
// - Edge to edge: the paper colour fills the window behind the system bars, whose icons follow light and dark; the
//   screens pad for the bars and the cut-outs.

package dev.genclass.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.CompositionLocalProvider
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import dev.genclass.app.features.cluks.LocalCluks
import dev.genclass.app.ui.GenClassTheme
import dev.genclass.app.ui.LocalAppScope
import dev.genclass.app.ui.LocalSession
import dev.genclass.app.ui.LocalStore

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val model = (application as GenClassApplication).model(intent)
        setContent {
            GenClassTheme {
                CompositionLocalProvider(
                    LocalSession provides model.session,
                    LocalStore provides model.store,
                    LocalAppScope provides model.scope,
                    LocalCluks provides model.cluks,
                ) {
                    AppShell(model)
                }
            }
        }
    }
}
