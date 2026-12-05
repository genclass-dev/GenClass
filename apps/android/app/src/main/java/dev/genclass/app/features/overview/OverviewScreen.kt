// The overview: the current app's own dashboard (the owner, 2026-12-04: "the overview should be about the one app").
// Its name at the top (the AppSwitcher, a menu of the account's apps when there is more than one) and the period menu,
// then what its dashboard shows: its status word, page loads, problems, fixed live, what needs attention first, its
// chart and its parts, for the chosen period (AppDashboard). The port of
// apps/ios/GenClass/Features/Home/HomeView.swift.
//
// Invariants:
// - One app, the current app (Store.currentApp: the one picked, else the most used). Nothing here counts, adds up or
//   compares apps; picking another app at the top changes Overview, Live, Cluks and Problems together.
// - The numbers are the server's for that app and period (GET /api/cli/app), as its dashboard shows them; the sample
//   is one app, labelled simulated.
// - Views stay still: a refresh that fails keeps the numbers on screen and adds one line that says so; only the
//   "Updated" and "Last page load" lines change with the time. A new period (the menu here or on Problems) or a pull
//   refreshes; nothing else does on its own.
// - Without a current app it says why in the words every tab uses (NoCurrentApp): the apps could not load, they are
//   on their way, or there is none yet.
// - Opening a visit (the Visits part) goes through `onOpenVisit`: the shell opens it over this page, in this tab.

package dev.genclass.app.features.overview

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.Format
import dev.genclass.app.features.appdetail.AppDashboard
import dev.genclass.app.features.appdetail.agingNow
import dev.genclass.app.ui.AppTitle
import dev.genclass.app.ui.LocalAppScope
import dev.genclass.app.ui.LocalSession
import dev.genclass.app.ui.LocalStore
import dev.genclass.app.ui.NoCurrentApp
import dev.genclass.app.ui.PagePadding
import dev.genclass.app.ui.RangeMenu
import dev.genclass.app.ui.RefreshBox
import dev.genclass.app.ui.SampleBanner
import dev.genclass.app.ui.Screen
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.TopBar
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant

/** The Overview tab's first page. `onOpenVisit(app, rec)` opens a visit of the current app over it, in this tab. */
@Composable
fun OverviewScreen(onOpenVisit: (appId: String, rec: String) -> Unit) {
    val store = LocalStore.current
    val session = LocalSession.current
    val scope = LocalAppScope.current
    // a new period refreshes (Swift: `.onChange(of: store.range) { Task { await store.refresh() } }`)
    LaunchedEffect(store) {
        snapshotFlow { store.range }.drop(1).collect { scope.launch { store.refresh() } }
    }
    Screen(
        topBar = {
            TopBar(
                title = { AppTitle("Overview") },
                actions = { RangeMenu(store.range, onSelect = { store.range = it }) },
            )
        },
    ) {
        val app = store.currentApp
        val sample = session.isSample
        if (app != null) {
            // without numbers the page itself says why (AppUnavailable, or its loading rows while it asks again); with
            // them, this line does, so one failure is never said twice
            val failed = if (store.currentStats != null) (store.currentStatsError ?: store.overviewError)?.line?.takeIf { it.isNotEmpty() } else null
            val updated = store.lastRefresh
            // another app is another page: its part, its sheet and its scroll start over
            key(app.id) {
                AppDashboard(
                    appId = app.id,
                    range = store.range,
                    refresh = { store.refresh() },
                    onOpenVisit = onOpenVisit,
                    top = {
                        if (sample) block("sample") { SampleBanner() }
                        if (failed != null) block("refresh-failed") { RefreshFailed(failed) }
                    },
                    bottom = {
                        if (updated != null) block("updated") { UpdatedLine(updated) }
                    },
                )
            }
        } else {
            RefreshBox(onRefresh = { store.refresh() }) {
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PagePadding, verticalArrangement = Arrangement.spacedBy(Theme.gap)) {
                    if (sample) item(key = "sample") { SampleBanner() }
                    // the list of apps could not load, is on its way, or is empty: the same words on every tab
                    item(key = "no-app") { NoCurrentApp(then = "It shows up here as soon as it sends its first page load.") }
                }
            }
        }
    }
}

/**
 * One line while the numbers on screen are older than the last ask: the refresh failed (the apps, or the current app's
 * numbers for the period). The numbers stay; this says so, in ink2.
 */
@Composable
private fun RefreshFailed(line: String) {
    Text("Could not refresh. $line", Modifier.fillMaxWidth(), style = Theme.type.footnote, color = Theme.ink2)
}

/** "Updated 3 min ago": when the numbers on screen were loaded, the disk copy's time after a launch (Store.lastRefresh). */
@Composable
private fun UpdatedLine(at: Instant) {
    val now = agingNow(Duration.ofSeconds(30))
    Text(
        "Updated " + Format.ago(at, now),
        Modifier.fillMaxWidth().padding(top = 4.dp),
        style = Theme.type.caption,
        color = Theme.ink3,
        textAlign = TextAlign.Center,
    )
}
