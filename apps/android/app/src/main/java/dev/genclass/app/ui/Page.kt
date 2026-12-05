// A screen's frame: its bar at the top and its page under it, the margins of a page, and pull to refresh. The port of
// what every iPhone screen does with `.toolbar`, `.padding(.horizontal, Theme.side).padding(.vertical, 12)`, `.page()`
// and `.refreshable`.
//
// Invariants:
// - Edge to edge: the bar pads itself for the status bar (TopBar); the page pads for the cut-outs at its sides. The
//   bottom (the navigation bar) is the shell's: a screen in a tab sits on the bottom bar, which pads for it.
// - Pull to refresh shows its spinner only while the work it started runs, and that work runs in the screen's own
//   scope (Swift's `.refreshable` ends with its view); nothing else moves (views stay still).
// - Colours are the Theme's: the page is paper, the spinner green on a panel.

package dev.genclass.app.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.pulltorefresh.PullToRefreshDefaults
import androidx.compose.material3.pulltorefresh.rememberPullToRefreshState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

/**
 * How far the Cluks button stands above the bottom bar (AppShell's CluksButton: 30 dp, rounded up). A page in a tab
 * ends this much lower, so its last line scrolls clear of the button instead of ending under it.
 */
val CluksClearance = 32.dp

/**
 * A page's margins inside its scrolling list: Theme.side at the sides, 12 dp above and below (the iPhone's
 * `.padding(.horizontal, Theme.side).padding(.vertical, 12)`), and below that CluksClearance, so the page's last line
 * is never under the raised Cluks button. `LazyColumn(contentPadding = PagePadding, ...)`.
 */
val PagePadding = PaddingValues(start = Theme.side, end = Theme.side, top = 12.dp, bottom = 12.dp + CluksClearance)

/**
 * A screen: `topBar` (a TopBar) over its page, on paper, the page padded for the cut-outs at the sides. The page fills
 * what is left; put a RefreshBox or a LazyColumn in it.
 *
 * ```
 * Screen(topBar = { TopBar(title = { AppTitle("Live") }) }) {
 *     RefreshBox(onRefresh = { store.refresh() }) {
 *         LazyColumn(Modifier.fillMaxSize(), contentPadding = PagePadding, verticalArrangement = Arrangement.spacedBy(Theme.gap)) { ... }
 *     }
 * }
 * ```
 */
@Composable
fun Screen(topBar: @Composable () -> Unit, modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    Column(modifier.page()) {
        topBar()
        Box(
            Modifier
                .fillMaxWidth()
                .weight(1f)
                .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)),
            content = content,
        )
    }
}

/**
 * Pull to refresh (Swift's `.refreshable`): pulling the scrolling list in `content` runs `onRefresh`, and the spinner
 * stays until it returns. A pull while one runs does nothing more. The work runs in this screen's scope: it stops if the
 * screen goes away. `content` must scroll (a LazyColumn, or a Column with verticalScroll).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RefreshBox(onRefresh: suspend () -> Unit, modifier: Modifier = Modifier, content: @Composable BoxScope.() -> Unit) {
    var refreshing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val work by rememberUpdatedState(onRefresh)
    val state = rememberPullToRefreshState()
    val c = Theme.colors
    PullToRefreshBox(
        isRefreshing = refreshing,
        onRefresh = {
            if (!refreshing) {
                refreshing = true
                scope.launch {
                    try {
                        work()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        // the Store keeps and shows its own errors; nothing thrown here may reach the app
                    } finally {
                        refreshing = false
                    }
                }
            }
        },
        modifier = modifier,
        state = state,
        indicator = {
            PullToRefreshDefaults.Indicator(
                state = state,
                isRefreshing = refreshing,
                modifier = Modifier.align(Alignment.TopCenter),
                containerColor = c.panel,
                color = c.green,
            )
        },
        content = content,
    )
}
