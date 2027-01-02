// The frame every screen hangs in: signed out, the sign-in; signed in or looking at the sample app, the four tabs and
// the bar under them with Cluks in the middle. The port of Root in apps/ios/GenClass/App/GenClassApp.swift and of
// apps/ios/GenClass/App/MainView.swift.
//
// Invariants:
// - Every tab is about the current app (Store.currentApp; the owner, 2026-12-04: "the overview should be about the one
//   app"): Overview is its dashboard, Live its visitors, Problems its problems, Cluks a chat about it. The AppSwitcher
//   at the top of a tab changes it for all of them; nothing adds anything up across apps.
// - A tab is built the first time it is opened and then stays alive, unseen, while another is in front: it keeps its
//   pages (its back stack) and its scroll. Only the page on screen in the tab in front is laid out, drawn, touched and
//   read by TalkBack; LocalTabInFront tells the others not to ask the server on their own (Swift: `tabInFront`).
// - A page opened in a tab (a visit) belongs to the app it was opened in: when the current app changes (a pick in any
//   tab or in Cluks, the app leaving the account), every tab goes back to its first page, so no tab still shows, or
//   asks the server about, the app before.
// - The Live tab's badge is the current app's visitors on its site now (Store.liveCount: null once the last answer is
//   older than Store.liveFor, so an old count is never shown as now; it goes away at that moment, LiveClock), and
//   TalkBack reads it with the tab.
// - The first refresh is keyed on Store.generation (AppModel.refreshOnce): once after a launch and once after each
//   change of person, never again for a recreated activity.
// - Back is the system's: it closes a page opened in the tab, then goes to Overview, then leaves the app. Cluks's sheet
//   closes on back, a swipe down, or its close button.
// - Edge to edge: the bar pads for the navigation bar and the tabs sit above it; each screen's TopBar pads for the
//   status bar.

package dev.genclass.app

import androidx.activity.compose.BackHandler
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountCircle
import androidx.compose.material.icons.filled.GridView
import androidx.compose.material.icons.filled.Sensors
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material.icons.outlined.AccountCircle
import androidx.compose.material.icons.outlined.GridView
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.SheetValue
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.snapshots.SnapshotStateMap
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.layoutId
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.genclass.app.core.Format
import dev.genclass.app.core.Session
import dev.genclass.app.features.account.AccountScreen
import dev.genclass.app.features.cluks.CluksSheet
import dev.genclass.app.features.live.LiveScreen
import dev.genclass.app.features.live.VisitStoryScreen
import dev.genclass.app.features.overview.OverviewScreen
import dev.genclass.app.features.problems.ProblemsScreen
import dev.genclass.app.features.signin.SignInScreen
import dev.genclass.app.ui.CluksMark
import dev.genclass.app.ui.LiveClock
import dev.genclass.app.ui.LocalSession
import dev.genclass.app.ui.LocalStore
import dev.genclass.app.ui.LocalTabInFront
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.monospacedDigit
import dev.genclass.app.ui.page
import dev.genclass.app.ui.pressScale
import dev.genclass.app.ui.pressable
import dev.genclass.app.ui.weight
import kotlinx.coroutines.launch

/** The four tabs, in the bar's order (Cluks sits between Live and Problems). */
enum class MainTab(val title: String, private val outlined: ImageVector, private val filled: ImageVector) {
    Home("Overview", Icons.Outlined.GridView, Icons.Filled.GridView),
    Live("Live", Icons.Outlined.Sensors, Icons.Filled.Sensors),
    Problems("Problems", Icons.Outlined.WarningAmber, Icons.Filled.WarningAmber),
    Account("Account", Icons.Outlined.AccountCircle, Icons.Filled.AccountCircle);

    /** the tab's icon: filled while it is the one in front */
    fun icon(selected: Boolean): ImageVector = if (selected) filled else outlined
}

/** Where a tap leads inside a tab. An app is never a place to go: it is the current app every tab already shows. */
sealed interface Route {
    /** the app the page belongs to: the page closes when another app is current */
    val app: String

    /** One visit of `app`, as a story (VisitStoryScreen). */
    data class Visit(override val app: String, val rec: String) : Route
}

/** Signed out: the sign-in. Signed in, or looking at the sample app: the tabs. A short cross-fade between the two. */
@Composable
fun AppShell(model: AppModel) {
    val session = LocalSession.current
    Crossfade(targetState = session.state == Session.State.SignedOut, animationSpec = tween(250), label = "root") { signedOut ->
        if (signedOut) SignInScreen() else MainView(model)
    }
}

/** the bar's height over the navigation bar (Swift: 56 pt) */
private val BarHeight = 56.dp

@Composable
private fun MainView(model: AppModel) {
    val store = LocalStore.current
    var tab by rememberSaveable { mutableStateOf(MainTab.Home) }
    var opened by rememberSaveable { mutableStateOf(listOf(MainTab.Home)) }
    var showCluks by rememberSaveable { mutableStateOf(false) }
    /** what each tab has opened over its first page (the visits): emptied when the current app changes */
    val paths = rememberSaveable(saver = PathsSaver) { mutableStateMapOf<MainTab, List<Route>>() }

    // the first refresh, and again after a reset (a sign-in, the sample)
    LaunchedEffect(store.generation) { model.refreshOnce() }
    // another app is current: a page of the app before, open in any tab, closes (and stops asking about it)
    LaunchedEffect(store) {
        snapshotFlow { store.currentApp?.id }.collect { id ->
            if (paths.values.any { stack -> stack.any { it.app != id } }) paths.clear()
        }
    }

    val select: (MainTab) -> Unit = { t ->
        if (t !in opened) opened = opened + t
        tab = t
    }
    val stack = paths[tab].orEmpty()
    // back closes the page on top of the tab, then goes to Overview, then (not handled here) leaves the app
    BackHandler(enabled = stack.isNotEmpty() || tab != MainTab.Home) {
        if (stack.isNotEmpty()) paths[tab] = stack.dropLast(1) else select(MainTab.Home)
    }

    Box(Modifier.page()) {
        Layers(
            keys = MainTab.entries.filter { it in opened },
            shown = tab,
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.navigationBars.only(WindowInsetsSides.Bottom))
                .padding(bottom = BarHeight),
        ) { t ->
            TabPages(
                tab = t,
                front = t == tab,
                stack = paths[t].orEmpty(),
                open = { r -> paths[t] = paths[t].orEmpty() + r },
                back = { paths[t]?.let { s -> if (s.isNotEmpty()) paths[t] = s.dropLast(1) } },
            )
        }
        val app = store.currentApp
        // the badge goes away by itself once its answer is older than Store.liveFor: one redraw then, no ticking
        LiveClock(until = app?.let { store.liveUntil(it.id) }) { now ->
            BottomBar(
                tab = tab,
                live = app?.let { store.liveCount(it.id, now) },
                liveApp = app?.name,
                select = select,
                cluks = { showCluks = true },
                modifier = Modifier.align(Alignment.BottomCenter),
            )
        }
    }

    if (showCluks) CluksHost(onDismiss = { showCluks = false })
}

/**
 * One tab: its first page, and over it the pages opened in it (`stack`), all kept alive; only the top one is shown.
 * `front`: the tab is the one in front.
 */
@Composable
private fun TabPages(tab: MainTab, front: Boolean, stack: List<Route>, open: (Route) -> Unit, back: () -> Unit) {
    val keys: List<Any> = listOf(FirstPage) + stack.mapIndexed { i, r -> OpenedPage(i, r) }
    val onOpenVisit: (String, String) -> Unit = { app, rec -> open(Route.Visit(app, rec)) }
    Layers(keys = keys, shown = keys.last()) { k ->
        when (k) {
            is OpenedPage -> {
                val inFront = front && k.index == stack.lastIndex
                CompositionLocalProvider(LocalTabInFront provides inFront) {
                    when (val r = k.route) {
                        is Route.Visit -> VisitStoryScreen(appId = r.app, rec = r.rec, inFront = inFront, onBack = back)
                    }
                }
            }
            else -> {
                val inFront = front && stack.isEmpty()
                CompositionLocalProvider(LocalTabInFront provides inFront) {
                    when (tab) {
                        MainTab.Home -> OverviewScreen(onOpenVisit = onOpenVisit)
                        MainTab.Live -> LiveScreen(active = inFront, onOpenVisit = onOpenVisit)
                        MainTab.Problems -> ProblemsScreen()
                        MainTab.Account -> AccountScreen()
                    }
                }
            }
        }
    }
}

/** A tab's first page, as a key of its layers. */
private data object FirstPage

/** A page opened in a tab, at `index` over its first page. */
private data class OpenedPage(val index: Int, val route: Route)

/**
 * Composes every one of `keys`' layers and lays out and draws only `shown`, at the whole size given: the others keep
 * their state (their scroll, their loaded story) and their effects run on, but they are not drawn, not touched and
 * not read by TalkBack. Swift's ZStack of tabs at opacity 0, and a NavigationStack's pages under the top one.
 */
@Composable
private fun <K : Any> Layers(keys: List<K>, shown: K, modifier: Modifier = Modifier, layer: @Composable (K) -> Unit) {
    Layout(
        modifier = modifier,
        content = {
            for (k in keys) {
                key(k) {
                    Box(Modifier.layoutId(k).then(if (k == shown) Modifier else Modifier.clearAndSetSemantics {})) { layer(k) }
                }
            }
        },
    ) { measurables, constraints ->
        val w = if (constraints.hasBoundedWidth) constraints.maxWidth else constraints.minWidth
        val h = if (constraints.hasBoundedHeight) constraints.maxHeight else constraints.minHeight
        val front = measurables.firstOrNull { it.layoutId == shown }?.measure(Constraints.fixed(w, h))
        layout(w, h) { front?.place(0, 0) }
    }
}

/** Saves each tab's opened pages across a recreated activity: tab, app and visit, three strings a page. */
private val PathsSaver = listSaver<SnapshotStateMap<MainTab, List<Route>>, String>(
    save = { paths ->
        paths.flatMap { (t, stack) ->
            stack.flatMap { r ->
                when (r) {
                    is Route.Visit -> listOf(t.name, r.app, r.rec)
                }
            }
        }
    },
    restore = { saved ->
        val paths = mutableStateMapOf<MainTab, List<Route>>()
        for (page in saved.chunked(3)) {
            if (page.size != 3) continue
            val t = MainTab.entries.firstOrNull { it.name == page[0] } ?: continue
            paths[t] = paths[t].orEmpty() + Route.Visit(page[1], page[2])
        }
        paths
    },
)

// ------------------------------------------------------------------------------------------------------ the bar

/**
 * The bar: Overview, Live, Cluks raised in the middle, Problems, Account. `live`: visitors on the current app's site
 * now, when known (Store.liveCount); `liveApp`: the current app's name, for what TalkBack reads with the Live tab.
 */
@Composable
private fun BottomBar(
    tab: MainTab,
    live: Int?,
    liveApp: String?,
    select: (MainTab) -> Unit,
    cluks: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = Theme.colors
    Row(
        modifier
            .fillMaxWidth()
            .background(c.panel)
            .drawBehind { drawRect(c.rule, size = Size(size.width, 1.dp.toPx())) }
            .windowInsetsPadding(WindowInsets.navigationBars.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom))
            .height(BarHeight)
            .padding(horizontal = 6.dp)
            .padding(top = 8.dp)
            .selectableGroup(),
        verticalAlignment = Alignment.Bottom,
    ) {
        TabItem(MainTab.Home, tab, live, liveApp, select)
        TabItem(MainTab.Live, tab, live, liveApp, select)
        CluksButton(cluks)
        TabItem(MainTab.Problems, tab, live, liveApp, select)
        TabItem(MainTab.Account, tab, live, liveApp, select)
    }
}

@Composable
private fun RowScope.TabItem(t: MainTab, tab: MainTab, live: Int?, liveApp: String?, select: (MainTab) -> Unit) {
    val c = Theme.colors
    val selected = t == tab
    val color = if (selected) c.green else c.ink3
    val source = remember { MutableInteractionSource() }
    val badge = if (t == MainTab.Live && live != null && live > 0) live else null
    // what TalkBack reads: "Live, 3 visitors on Polar Parts now"; just the tab's name when the badge shows nothing
    val words = t.title + (badge?.let { ", " + Format.plural(it, "visitor", "visitors") + " on " + (liveApp ?: "the site") + " now" } ?: "")
    Column(
        Modifier
            .weight(1f)
            .selectable(selected = selected, interactionSource = source, indication = null, role = Role.Tab) { select(t) }
            .semantics { contentDescription = words }
            .pressScale(source),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Box(Modifier.size(24.dp)) {
            Icon(t.icon(selected), contentDescription = null, tint = color, modifier = Modifier.fillMaxSize())
            if (badge != null) {
                Box(
                    Modifier
                        .align(Alignment.TopEnd)
                        .wrapContentSize(Alignment.TopEnd, unbounded = true)
                        .offset(x = 14.dp, y = (-6).dp)
                        .background(c.green, CircleShape)
                        .defaultMinSize(minWidth = 16.dp, minHeight = 16.dp)
                        .padding(horizontal = 5.dp)
                        .clearAndSetSemantics {},
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        if (badge > 99) "99+" else "$badge",
                        style = Theme.type.caption2.copy(fontSize = 10.sp, lineHeight = 12.sp).weight(FontWeight.Bold).monospacedDigit(),
                        color = c.onGreen,
                        textAlign = TextAlign.Center,
                        maxLines = 1,
                    )
                }
            }
        }
        Text(
            t.title,
            Modifier.clearAndSetSemantics {},
            style = Theme.type.caption2.weight(if (selected) FontWeight.SemiBold else FontWeight.Normal),
            color = color,
            maxLines = 1,
        )
    }
}

/** Cluks: the mark on a green square, raised over the bar, its name under it. Opens the chat about the current app. */
@Composable
private fun RowScope.CluksButton(onClick: () -> Unit) {
    val c = Theme.colors
    val square = RoundedCornerShape(18.dp)
    Column(
        Modifier
            .weight(1f)
            .wrapContentHeight(Alignment.Bottom, unbounded = true)
            .offset(y = (-10).dp)
            .pressable(onClick = onClick)
            .semantics { contentDescription = "Ask Cluks" },
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Box(
            Modifier.size(58.dp).background(c.green, square).border(3.dp, c.paper, square),
            contentAlignment = Alignment.Center,
        ) {
            CluksMark(size = 38.dp, color = c.onGreen)
        }
        Text("Cluks", Modifier.clearAndSetSemantics {}, style = Theme.type.caption2.weight(FontWeight.SemiBold), color = c.ink2, maxLines = 1)
    }
}

// --------------------------------------------------------------------------------------------------- Cluks's sheet

/** Cluks's chat in a full-height sheet (Swift: `.sheet` with the large detent and its drag indicator). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun CluksHost(onDismiss: () -> Unit) {
    val state = rememberBottomSheetState(initialValue = SheetValue.Hidden, enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded))
    val scope = rememberCoroutineScope()
    val c = Theme.colors
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        // full height under the status bar, with a little of the page behind showing (the iPhone's large sheet)
        modifier = Modifier.windowInsetsPadding(WindowInsets.statusBars).padding(top = 10.dp),
        sheetState = state,
        containerColor = c.paper,
        contentColor = c.ink,
        // padded for the navigation bar and the keyboard: the chat's box stays above both
        contentWindowInsets = { WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom) },
    ) {
        CluksSheet(
            onClose = {
                scope.launch { state.hide() }.invokeOnCompletion { if (!state.isVisible) onDismiss() }
            },
        )
    }
}
