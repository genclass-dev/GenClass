// One app, as its dashboard shows it: how it is doing, the problems to look at first, what GenClass fixed live, the
// visitors, the recorded visits, the pages' speed and what the coding agent did. Each part is a section the person
// switches between at the top; the numbers are the dashboard's own (GET /api/cli/app). `AppDashboard` is that page,
// and the Overview tab is AppDashboard for the current app (OverviewScreen): there is no page of an app to open, every
// tab already shows the current one. The port of apps/ios/GenClass/Features/AppDetail/AppDashboard.swift.
//
// Invariants:
// - Every number is the server's, made the way the dashboard page makes it (telemetry-worker/src/pages.ts, through
//   AppStats): Problems found is the model's and the measured checks' (problemsOf), Fixed live has the dashboard's line
//   under it, "To fix" and Problems are the dashboard's kinds (problemList), the chart has the measured checks'
//   slot (trend), the visit numbers come from the visits table (visits()). Nothing is added up across apps.
// - "No problems" is said from the totals, never from an empty list: problems the lists do not name (no page, the
//   plan's limit, a plan with the totals only) are said in words.
// - How a problem is fixed is shown only when the app's plan has it (`locked.prompts` absent), as on the dashboard
//   (pages.ts FIXLOCK); otherwise the problem sheet names the plan that has it.
// - The period is the overview's own (Store.range), which only the period menu changes: coming back from a visit or a
//   sheet never resets it.
// - Views stay still: a load that fails keeps what is on screen; a part asks again on pull to refresh, and the Speed
//   part asks again only while the last answer left visits unread (one line says how many). Nothing here runs a timer
//   that dims or redraws; the "last page load" line ages by itself, and the visits' "now" goes once its answer is old
//   (LiveClock).
// - An app the plan does not cover, or that is no longer in the account, says so in a plain sentence, without a Try
//   again that cannot help (AppUnavailable).
// - The caller keys it by the app (`key(app.id)`): another app is another page, its part, its sheet and its scroll
//   start over.

package dev.genclass.app.features.appdetail

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.OpenInBrowser
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.SheetValue
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.Impact
import dev.genclass.app.core.AppStats
import dev.genclass.app.core.Format
import dev.genclass.app.core.Funnel
import dev.genclass.app.core.Heat
import dev.genclass.app.core.HeatFinding
import dev.genclass.app.core.HeatPage
import dev.genclass.app.core.IssueKind
import dev.genclass.app.core.KeyCount
import dev.genclass.app.core.Kinds
import dev.genclass.app.core.PaintMetric
import dev.genclass.app.core.Place
import dev.genclass.app.core.RecentEvent
import dev.genclass.app.core.StatsRange
import dev.genclass.app.core.Store
import dev.genclass.app.core.Verdict
import dev.genclass.app.ui.RecordedLine
import dev.genclass.app.ui.AppUnavailable
import dev.genclass.app.ui.BarList
import dev.genclass.app.ui.BarRow
import dev.genclass.app.ui.Cell
import dev.genclass.app.ui.LiveClock
import dev.genclass.app.ui.LoadingRows
import dev.genclass.app.ui.LocalAppScope
import dev.genclass.app.ui.LocalSession
import dev.genclass.app.ui.LocalStore
import dev.genclass.app.ui.LocalTabInFront
import dev.genclass.app.ui.Notice
import dev.genclass.app.ui.OpenRow
import dev.genclass.app.ui.PagePadding
import dev.genclass.app.ui.PlainButton
import dev.genclass.app.ui.PlanLine
import dev.genclass.app.ui.RefreshBox
import dev.genclass.app.ui.SectionLabel
import dev.genclass.app.ui.StatTile
import dev.genclass.app.ui.StatusWord
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.Tile
import dev.genclass.app.ui.TileGrid
import dev.genclass.app.ui.TileRow
import dev.genclass.app.ui.VisitRow
import dev.genclass.app.ui.isAppInFront
import dev.genclass.app.ui.monospaced
import dev.genclass.app.ui.monospacedDigit
import dev.genclass.app.ui.panel
import dev.genclass.app.ui.pressScale
import dev.genclass.app.ui.rememberOpenLink
import dev.genclass.app.ui.weight
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant
import kotlin.math.max
import kotlin.math.min

/** The dashboard's parts, in the picker's order, named as on the iPhone. */
internal enum class AppPart(val title: String) {
    Overview("Overview"),
    Problems("Problems"),
    Visitors("Visitors"),
    Visits("Visits"),
    Speed("Speed"),
    Agent("Agent"),
}

/** rounds of asking again for unread visits, as the dashboard bounds its own (heat-ui.ts readMore) */
private const val READ_ROUNDS = 8

/** the green chips' corner (the iPhone's 8 pt) */
private val ChipShape = RoundedCornerShape(8.dp)

/**
 * One app's dashboard for a period: the part picker, the part, and the way to the full dashboard, in a page that pulls
 * to refresh. `refresh` reloads the numbers (the overview's refresh); a pull also asks again for what the part on screen
 * shows on its own (the visits, the page timings). `top` and `bottom` place blocks above and below the parts
 * (PageList.block). `onOpenVisit(app, rec)` opens a recorded visit over this page, in its tab.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AppDashboard(
    appId: String,
    range: StatsRange,
    refresh: suspend () -> Unit,
    onOpenVisit: (appId: String, rec: String) -> Unit,
    modifier: Modifier = Modifier,
    top: PageList.() -> Unit = {},
    bottom: PageList.() -> Unit = {},
) {
    val store = LocalStore.current
    val session = LocalSession.current
    val scope = LocalAppScope.current
    val open = rememberOpenLink()
    val c = Theme.colors
    var part by rememberSaveable { mutableStateOf(AppPart.Overview) }
    val stats = store.stats(appId, range)
    val error = store.statsError(appId, range)

    // the problem sheet: the problem itself while it is open, and its name in the saved state so it opens again after
    // the activity is recreated (on the numbers then, or not at all when they no longer have it)
    var pickedKey by rememberSaveable { mutableStateOf<String?>(null) }
    var picked by remember { mutableStateOf(pickedKey?.let { k -> stats?.let { PickedProblem.find(it, k) } }) }
    LaunchedEffect(Unit) { if (picked == null && pickedKey != null) pickedKey = null }
    val pick: (PickedProblem) -> Unit = { p ->
        picked = p
        pickedKey = p.key
    }

    // the Speed part's "Reading 40 more in the background", while it asks again for unread visits
    var reading by remember { mutableStateOf(false) }
    val inFront = LocalTabInFront.current && isAppInFront()

    // the numbers for the period (Swift: `.task(id: range)`)
    LaunchedEffect(range) { store.loadStats(appId, range) }
    // the recorded visits, each time the Visits part is shown
    if (stats != null && part == AppPart.Visits) {
        LaunchedEffect(Unit) { store.loadVisits(appId) }
    }
    // the page timings, only while this page is the one on screen and the app is in front; an answer that left visits
    // unread is asked for again (each time the part shows, and in a few rounds now), never kept as the last word
    if (stats != null && part == AppPart.Speed) {
        LaunchedEffect(inFront) {
            if (inFront) readHeat(store, appId) { reading = it }
        }
    }

    val list = rememberLazyListState()
    // the visits' "now" is redrawn once, when the last answer stops being now (Store.liveFor), never on a timer
    LiveClock(until = if (stats != null && part == AppPart.Visits) store.liveUntil(appId) else null) { now ->
        RefreshBox(
            onRefresh = {
                val start = Instant.now()
                refresh()
                reload(part, appId, store, start)
            },
            modifier = modifier,
        ) {
            LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PagePadding) {
                val page = PageList(this)
                page.top()
                // the parts, while the numbers load too; not under a sentence that says the app cannot be shown
                if (stats != null || error == null) {
                    page.block("parts") { PartPicker(part) { part = it } }
                }
                if (stats != null) {
                    when (part) {
                        AppPart.Overview -> page.overviewPart(appId, stats, open = { pick(PickedProblem.of(it)) }, showAll = { part = AppPart.Problems })
                        AppPart.Problems -> page.problemsPart(stats, pick)
                        AppPart.Visitors -> page.visitorsPart(stats)
                        AppPart.Visits -> page.visitsPart(
                            appId, session.isSample, store, now,
                            retry = { scope.launch { store.loadVisits(appId) } },
                            onOpenVisit = onOpenVisit,
                        )
                        AppPart.Speed -> page.speedPart(
                            appId, session.isSample, store, reading,
                            retry = { scope.launch { store.loadHeat(appId, force = true) } },
                        )
                        AppPart.Agent -> page.agentPart(stats)
                    }
                    val url = stats.dashboardURL ?: store.app(appId)?.dashboardURL
                    if (url != null) {
                        page.block("dashboard", extraTop = 6.dp) {
                            OpenRow(
                                "Open the full dashboard",
                                Modifier.panel(),
                                detail = "On ${session.siteName}, in your browser",
                                icon = Icons.Outlined.OpenInBrowser,
                            ) { open(url) }
                        }
                    }
                } else if (error != null) {
                    page.block("unavailable") {
                        AppUnavailable("Could not load this app", error) { scope.launch { store.loadStats(appId, range, force = true) } }
                    }
                } else {
                    page.block("loading") { LoadingRows(count = 4) }
                }
                page.bottom()
            }
        }
    }

    val shown = picked
    if (shown != null) {
        // half the screen first, pulled up to full height (the iPhone's [.medium, .large] detents)
        val sheet = rememberBottomSheetState(
            initialValue = SheetValue.Hidden,
            enabledValues = setOf(SheetValue.Hidden, SheetValue.PartiallyExpanded, SheetValue.Expanded),
        )
        ModalBottomSheet(
            onDismissRequest = {
                picked = null
                pickedKey = null
            },
            // under the status bar, with a little of the page behind showing (the iPhone's sheet)
            modifier = Modifier.windowInsetsPadding(WindowInsets.statusBars).padding(top = 10.dp),
            sheetState = sheet,
            containerColor = c.paper,
            contentColor = c.ink,
        ) {
            IssueSheet(shown.issue, stats, shown.pages)
        }
    }
}

/**
 * After a pull: what the part on screen loads on its own is asked for again, so a failed load is retried and the page
 * timings are not the first answer forever. The visits are skipped when the refresh itself just brought them.
 */
private suspend fun reload(part: AppPart, app: String, store: Store, since: Instant) {
    when (part) {
        AppPart.Visits -> if ((store.visitsAt[app] ?: Instant.MIN) < since) store.loadVisits(app)
        AppPart.Speed -> store.loadHeat(app, force = true)
        else -> Unit
    }
}

/** Visits the last timings answer has not read yet: unread and from an older story (Heat.pending, Heat.behind). */
private fun left(h: Heat?): Long = if (h == null) 0L else h.pending.toLong() + h.behind.toLong()

/**
 * The page timings, then, while visits are left unread, asking again: at most READ_ROUNDS times, and not after two asks
 * in a row that read nothing more, or one that failed. `reading` says when it is asking again (the read line's words).
 */
private suspend fun readHeat(store: Store, app: String, reading: (Boolean) -> Unit) {
    try {
        store.loadHeat(app, force = left(store.heats[app]) > 0)
        var stuck = 0
        repeat(READ_ROUNDS) {
            currentCoroutineContext().ensureActive()
            val before = left(store.heats[app])
            if (before <= 0 || store.heatErrors[app] != null) return
            reading(true)
            store.loadHeat(app, force = true)
            if (left(store.heats[app]) >= before) {
                stuck += 1
                if (stuck > 1) return
            } else {
                stuck = 0
            }
        }
    } finally {
        reading(false)
    }
}

// ------------------------------------------------------------------------------------------------------ the picker

/** The parts as a row of chips that scrolls sideways, from one edge of the screen to the other; the one shown is green. */
@Composable
private fun PartPicker(part: AppPart, pick: (AppPart) -> Unit) {
    val c = Theme.colors
    Row(
        Modifier
            .bleed(Theme.side)
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = Theme.side)
            .selectableGroup(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        for (p in AppPart.entries) {
            key(p) {
                val selected = p == part
                val source = remember { MutableInteractionSource() }
                Box(
                    Modifier
                        .heightIn(min = 36.dp)
                        .selectable(selected = selected, interactionSource = source, indication = null, role = Role.Tab) { pick(p) }
                        .pressScale(source)
                        .background(if (selected) c.green else c.panel, ChipShape)
                        .then(if (selected) Modifier else Modifier.border(1.dp, c.rule, ChipShape))
                        .padding(horizontal = 14.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        p.title,
                        style = Theme.type.subheadline.weight(if (selected) FontWeight.SemiBold else FontWeight.Normal),
                        color = if (selected) c.onGreen else c.ink2,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

/**
 * Lays its content out `side` wider at each end and places it that far to the left, so a row that scrolls sideways
 * reaches the screen's edges while its first chip lines up with the page (the iPhone's `.padding(.horizontal, -side)`).
 */
private fun Modifier.bleed(side: Dp): Modifier = this.layout { measurable, constraints ->
    val extra = (side * 2).roundToPx()
    val inner = if (constraints.hasBoundedWidth) {
        constraints.copy(minWidth = constraints.minWidth + extra, maxWidth = constraints.maxWidth + extra)
    } else {
        constraints
    }
    val p = measurable.measure(inner)
    val width = if (constraints.hasBoundedWidth) (p.width - extra).coerceIn(constraints.minWidth, constraints.maxWidth) else p.width
    layout(width, p.height) { p.place(if (constraints.hasBoundedWidth) -(extra / 2) else 0, 0) }
}

// ---------------------------------------------------------------------------------------------------- overview

private fun PageList.overviewPart(appId: String, stats: AppStats, open: (IssueKind) -> Unit, showAll: () -> Unit) {
    val v = Verdict(stats)
    block("ov-status") { StatusCard(appId, stats, v) }
    if (v.waiting) return

    block("ov-tiles") { OverviewTiles(stats) }

    if (stats.series.any { it.found > 0 || it.checks > 0 }) {
        block("ov-chart") {
            Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SectionLabel("Problems over time")
                ProblemsChart(stats, Modifier.fillMaxWidth().height(170.dp))
            }
        }
    }

    // the dashboard's "To fix": the first three kinds that are not cosmetic (pages.ts advisor)
    val kinds = stats.issueKinds
    val first = kinds.filter { it.impact != Impact.Cosmetic }.take(3)
    if (kinds.isNotEmpty()) {
        block("ov-fix") { ToFix(kinds.size, first, open, showAll) }
        // the lists stopped at the plan's problems a month: the dashboard's banner says so on its overview too
        val limit = stats.problemsLimit
        if (limit != null) block("ov-limit") { LimitLine(limit) }
    } else if (stats.problems > 0) {
        block("ov-unlisted") { UnlistedProblems(stats) }
    }
    if (stats.recorded > 0) block("ov-recorded") { RecordedLine(stats) }

    val did = stats.didOnPage
    if (did.isNotEmpty()) {
        block("ov-did") {
            Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SectionLabel("What GenClass did on the page")
                BarList(did.map { BarRow(id = it.key, title = Kinds.action(it.key), count = it.count, tint = Theme.green) })
            }
        }
    }

    if (stats.recent.isNotEmpty()) {
        block("ov-latest") { Latest(stats.recent.take(8)) }
    }
}

/** The status word (or the waiting line in ink3), what it means, when the last page load came, and "Simulated data". */
@Composable
private fun StatusCard(appId: String, stats: AppStats, v: Verdict) {
    Column(Modifier.panel(padding = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        // a waiting app has no status word: its line is ink3, never a status colour (StatusWord draws it so)
        StatusWord(v, style = Theme.type.title.weight(FontWeight.Bold))
        Text(v.detail, style = Theme.type.subheadline, color = Theme.ink2)
        if (!v.waiting) SeenLine(appId, stats.lastEvent, Modifier.padding(top = 2.dp))
        if (stats.demo) {
            Text("Simulated data", style = Theme.type.caption.weight(FontWeight.SemiBold), color = Theme.ink3)
        }
    }
}

/**
 * "Last page load 3 min ago", and who is on the site now while the last answer about it is fresh (Store.liveCount: an
 * answer older than Store.liveFor says nothing). One line that ages by itself; nothing else redraws for it.
 */
@Composable
private fun SeenLine(appId: String, last: Instant?, modifier: Modifier = Modifier) {
    val store = LocalStore.current
    val now = agingNow(Duration.ofSeconds(15))
    val live = store.liveCount(appId, now)
    Row(
        modifier.semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Text("Last page load " + Format.ago(last, now), style = Theme.type.caption, color = Theme.ink3)
        if (live != null && live > 0) {
            Text("·", Modifier.clearAndSetSemantics {}, style = Theme.type.caption, color = Theme.ink3)
            Text(
                Format.plural(live, "visitor", "visitors") + " on the site now",
                style = Theme.type.caption.weight(FontWeight.SemiBold),
                color = Theme.green,
            )
        }
    }
}

/** Page loads, Problems found, Fixed live, and Visits (or Possible issues): the dashboard's four tiles (pages.ts tiles). */
@Composable
private fun OverviewTiles(stats: AppStats) {
    TileGrid {
        TileRow {
            Tile {
                StatTile(
                    "Page loads",
                    Format.number(stats.pageLoads),
                    note = Format.change(stats.pageLoads, stats.before("sessions"), stats.range),
                )
            }
            Tile {
                // the model's problems and the measured checks', against the same two before (pages.ts tiles, problemsOf)
                StatTile(
                    "Problems found",
                    Format.number(stats.problems),
                    note = Format.change(stats.problems, stats.before("detections")?.let { it + (stats.before("checks") ?: 0) }, stats.range),
                )
            }
        }
        TileRow {
            Tile { StatTile("Fixed live", Format.number(stats.fixedLiveTotal), note = stats.fixedLiveNote, tint = Theme.green) }
            // the dashboard's fourth usage card: visits when the app sends them, else the possible issues (pages.ts usage)
            val visits = stats.total("ix_sessions")
            if (visits > 0 || stats.series.any { it.visits > 0 }) {
                Tile {
                    StatTile("Visits", Format.number(visits), note = Format.change(visits, stats.before("ix_sessions"), stats.range))
                }
            } else {
                Tile { StatTile("Possible issues", Format.number(stats.possible), note = "not counted as problems") }
            }
        }
    }
}

/** The first kinds to fix, with "All N" to the Problems part when there are more; one line when all are cosmetic (`first` is empty). */
@Composable
private fun ToFix(all: Int, first: List<IssueKind>, open: (IssueKind) -> Unit, showAll: () -> Unit) {
    Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            SectionLabel(if (first.isEmpty()) "Only cosmetic issues" else "To fix", Modifier.weight(1f))
            if (all > first.size) {
                PlainButton("All $all", style = Theme.type.footnote.weight(FontWeight.SemiBold), onClick = showAll)
            }
        }
        if (first.isEmpty()) {
            Text("Everything found is cosmetic: it changes how pages look, not what visitors can do.", style = Theme.type.subheadline, color = Theme.ink2)
        }
        first.forEachIndexed { i, k ->
            if (i > 0) HorizontalDivider(color = Theme.rule)
            IssueKindRow(k) { open(k) }
        }
    }
}

/** The latest events: their kind's colour, name and page, when, and "Fixed live" when GenClass acted on the page. */
@Composable
private fun Latest(recent: List<RecentEvent>) {
    val c = Theme.colors
    Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        SectionLabel("Latest")
        for (e in recent) {
            key(e.index) {
                Row(
                    Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.padding(vertical = 5.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.width(3.dp).height(30.dp).background(Theme.kind(e.kind)))
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                        Text(Kinds.type(e.kind).name, style = Theme.type.subheadline, color = c.ink)
                        Text(e.route, style = Theme.type.caption.monospaced(), color = c.ink3, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                    }
                    Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(1.dp)) {
                        Text(Format.ago(e.at), style = Theme.type.caption, color = c.ink3)
                        if (e.acted) Text("Fixed live", style = Theme.type.caption.weight(FontWeight.SemiBold), color = c.green)
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------------- problems

/**
 * Every kind of problem of the period, the most frequent first, each with its pages (pages.ts cards), then the
 * possible ones. Whether there are problems is the totals' answer; what the lists leave out is said under them.
 */
private fun PageList.problemsPart(stats: AppStats, open: (PickedProblem) -> Unit) {
    val kinds = stats.issueKinds
    val possible = stats.possibleIssues
    if (stats.waiting) {
        block("pr-waiting") { Notice(Verdict.waitingForFirstLoad.title, text = Verdict.waitingForFirstLoad.detail) }
    } else if (stats.problems == 0 && stats.errors == 0) {
        // from the totals: an empty list alone never says "no problems"
        block("pr-none") {
            Notice(
                "No problems " + stats.range.inWords,
                text = "GenClass watched " + Format.plural(stats.pageLoads, "page load", "page loads") + " and found nothing to report.",
            )
        }
    }
    if (stats.problems > 0 && (kinds.isEmpty() || stats.problemsLimit != null)) {
        block("pr-unlisted") { UnlistedProblems(stats) }
    }
    if (kinds.isNotEmpty()) {
        val note = stats.withoutPageNote
        val footer: (@Composable () -> Unit)? = if (note == null) {
            null
        } else {
            { Text(note, Modifier.padding(top = 6.dp), style = Theme.type.caption, color = Theme.ink3) }
        }
        panel(
            "pr-kinds",
            kinds,
            header = { SectionLabel(Format.plural(kinds.size, "kind of problem", "kinds of problem") + ", the most frequent first") },
            footer = footer,
        ) { k -> IssueKindRow(k) { open(PickedProblem.of(k)) } }
    }
    if (stats.errors > 0) {
        // errors the app's own error tracking sent: a fact, never a model finding, so not among the kinds above
        block("pr-errors") {
            Text(
                Format.plural(stats.errors, "error", "errors") + " " + stats.range.inWords +
                    ", sent by the app's error tracking. Their messages and stack traces are on the dashboard.",
                Modifier.panel(),
                style = Theme.type.subheadline,
                color = Theme.ink2,
            )
        }
    }
    if (possible.isNotEmpty()) {
        panel("pr-possible", possible, header = { SectionLabel("Possible, not confirmed (${possible.size})") }) { i ->
            IssueRow(i) { open(PickedProblem.of(i)) }
        }
    }
}

// ---------------------------------------------------------------------------------------------------- visitors

/** A breakdown's key as people read it, in the dashboard's words (pages.ts nice). */
private object BreakdownKey {
    private val twoLetters = Regex("^[A-Z]{2}$")

    fun nice(k: String): String = when (k) {
        "(direct)" -> "Direct or unknown"
        "(other)" -> "Other"
        "(unknown)" -> "Unknown"
        else -> k
    }

    /** A country: its flag and name for a two-letter code, else the key in words ("(unknown)" is "Unknown", no flag). */
    fun country(k: String): String = if (twoLetters.matches(k)) Place.flag(k) + "  " + Place.name(k) else nice(k)

    /** A device ("mobile" is "Mobile"), or the key in words. */
    fun device(k: String): String = if (k.startsWith("(")) nice(k) else k.replaceFirstChar { it.uppercase() }

    /** "page TAB element" as one line: the element, on its page. */
    fun element(k: String): String {
        val parts = k.split("\t", limit = 2)
        // as Swift's split, which leaves out an empty side
        return if (parts.size == 2 && parts[0].isNotEmpty() && parts[1].isNotEmpty()) "${parts[1]}  on ${parts[0]}" else k
    }
}

private fun PageList.visitorsPart(stats: AppStats) {
    val lock = stats.analyticsLock
    if (lock != null) {
        block("vs-lock") { PlanLine("Visitor analytics come with " + (lock.plan ?: "a plan") + ".", lock.upgradeURL) }
        return
    }
    if (!stats.analyticsOn) {
        block("vs-none") {
            Notice(
                "No visits " + stats.range.inWords,
                text = "Visitor numbers appear here once the app has interaction analytics on and someone visits.",
            )
        }
        return
    }
    val visits = stats.visits
    block("vs-tiles") { VisitorTiles(stats) }
    breakdown("vs-pages", "Top pages", stats.list("ix_views"), mono = true)
    // the dashboard hides where visits come from and what they came on until the app sends visits
    if (visits > 0) {
        breakdown("vs-ref", "Where visitors come from", stats.list("ix_ref"), name = BreakdownKey::nice)
        breakdown("vs-country", "Countries", stats.list("ix_country"), name = BreakdownKey::country)
        breakdown("vs-device", "Devices", stats.list("ix_device"), name = BreakdownKey::device)
        breakdown("vs-browser", "Browsers", stats.list("ix_browser"), name = BreakdownKey::nice)
    }
    stats.funnels.forEachIndexed { i, f -> block("vs-funnel|$i") { FunnelPanel(f) } }
    breakdown("vs-click", "Most clicked", stats.list("ix_click"), mono = true, name = BreakdownKey::element)
    breakdown("vs-rage", "Rage clicks", stats.list("ix_rage"), mono = true, red = true, name = BreakdownKey::element)
    breakdown("vs-dead", "Clicks with no response", stats.list("ix_dead"), mono = true, name = BreakdownKey::element)
    if (visits > 0) {
        breakdown("vs-entry", "Where visits start", stats.visitsEntry, mono = true)
        breakdown("vs-exit", "Where visits end", stats.visitsExit, mono = true)
    }
}

/** Visits and page views; with visits, pages per visit and one-page visits (pages.ts visits()). */
@Composable
private fun VisitorTiles(stats: AppStats) {
    val visits = stats.visits
    TileGrid {
        TileRow {
            if (stats.visitsNeedNewestRuntime) {
                Tile { StatTile("Visits", "–", note = "Visits need the newest @genclass/runtime") }
            } else {
                Tile { StatTile("Visits", Format.number(visits), note = visitsChange(stats)) }
            }
            Tile {
                StatTile("Page views", Format.number(stats.pageViews), note = Format.change(stats.pageViews, stats.before("ix_views"), stats.range))
            }
        }
        if (visits > 0) {
            // from the visits table, as the dashboard (pages.ts visits(): V.pages / V.sessions, share(V.bounces, V.sessions))
            TileRow {
                Tile { StatTile("Pages per visit", stats.pagesPerVisit ?: "–") }
                Tile { StatTile("One-page visits", stats.onePageVisits ?: "–", note = "bounce rate") }
            }
        }
    }
}

/** The visits' change, only against a period that had some (pages.ts visits(): `pv ? delta(...) : ""`). */
private fun visitsChange(stats: AppStats): String? {
    val before = stats.before("ix_sessions") ?: return null
    if (before <= 0) return null
    val now = stats.total("ix_sessions")
    return Format.change(if (now > 0) now else stats.visits, before, stats.range)
}

/** One breakdown in a panel: its title, then its first rows as a bar list (`red` for rage clicks). Nothing when empty. */
private fun PageList.breakdown(
    key: String,
    title: String,
    rows: List<KeyCount>,
    mono: Boolean = false,
    red: Boolean = false,
    name: (String) -> String = { it },
) {
    if (rows.isEmpty()) return
    block(key) {
        val tint = if (red) Theme.red else Theme.bar
        Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            SectionLabel(title)
            BarList(rows.map { BarRow(id = it.key, title = name(it.key), count = it.count, tint = tint) }, mono = mono)
        }
    }
}

/** A funnel: each step, how many reached it and what share of the first step, with a bar. */
@Composable
private fun FunnelPanel(funnel: Funnel) {
    val c = Theme.colors
    val first = max(1, funnel.counts.firstOrNull() ?: 1)
    Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        SectionLabel("Funnel: " + funnel.name)
        funnel.steps.forEachIndexed { i, step ->
            val n = funnel.counts.getOrNull(i) ?: 0
            Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        step,
                        Modifier.weight(1f),
                        style = Theme.type.subheadline.monospaced(),
                        color = c.ink,
                        maxLines = 1,
                        overflow = TextOverflow.MiddleEllipsis,
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(Format.number(n), style = Theme.type.subheadline.weight(FontWeight.Medium).monospacedDigit(), color = c.ink2)
                    Spacer(Modifier.width(8.dp))
                    Text(
                        Format.percent(n, first),
                        Modifier.widthIn(min = 44.dp),
                        style = Theme.type.caption.monospacedDigit(),
                        color = c.ink3,
                        textAlign = TextAlign.End,
                    )
                }
                // a step counted above the first (or a first of none) fills its row and no more, as the dashboard's bar
                // does inside its box (pages.ts funnels: 100 * n / first %)
                Canvas(Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(50))) {
                    drawRect(c.rule)
                    drawRect(c.green, size = Size(max(2.dp.toPx(), size.width * min(1f, n.toFloat() / first.toFloat())), size.height))
                }
            }
        }
    }
}

// ------------------------------------------------------------------------------------------------------ visits

private fun PageList.visitsPart(
    appId: String,
    sample: Boolean,
    store: Store,
    now: Instant,
    retry: () -> Unit,
    onOpenVisit: (appId: String, rec: String) -> Unit,
) {
    if (sample) {
        block("vi-sample") {
            Notice(
                "Recorded visits",
                text = "With your own app, each visit shows here as a story: the pages, the clicks and what went wrong. Sign in to see yours.",
            )
        }
        return
    }
    val list = store.visits[appId]
    val error = store.visitsErrors[appId]
    if (list != null) {
        if (list.visits.isEmpty()) {
            block("vi-none") { Notice("No recorded visits yet", text = "Visits appear here once Live Watch is on for this app and someone visits.") }
            return
        }
        // "now" only while the last answer is fresh and the last ask did not fail
        val fresh = store.livePollError(appId) == null && Store.isLive(store.visitsAt[appId], now)
        val live = list.live?.toSet().orEmpty()
        panel("vi-list", list.visits.take(60), header = { SectionLabel("Visits, newest first") }) { v ->
            VisitRow(v, live = fresh && v.rec in live) { onOpenVisit(appId, v.rec) }
        }
        val limit = list.limit
        if (limit != null) {
            block("vi-limit") {
                Text(
                    "${Format.number(list.used)} of ${Format.number(limit)} recordings this month",
                    Modifier.fillMaxWidth(),
                    style = Theme.type.caption,
                    color = Theme.ink3,
                    textAlign = TextAlign.Center,
                )
            }
        }
    } else if (error != null) {
        block("vi-error") { AppUnavailable("Could not load the visits", error, retry = retry) }
    } else {
        block("vi-loading") { LoadingRows(count = 3) }
    }
}

// ------------------------------------------------------------------------------------------------------- speed

private fun PageList.speedPart(appId: String, sample: Boolean, store: Store, reading: Boolean, retry: () -> Unit) {
    if (sample) {
        block("sp-sample") {
            Notice(
                "Page speed",
                text = "With your own app, each page shows how fast it paints for real visitors and what slows it down. Sign in to see yours.",
            )
        }
        return
    }
    val heat = store.heats[appId]
    val error = store.heatErrors[appId]
    if (heat != null) {
        if (heat.pages.isEmpty()) {
            block("sp-none") { Notice("No page timings yet", text = "Timings appear once recorded visits have been read. " + readLine(heat, reading)) }
            return
        }
        if (heat.findings.isNotEmpty()) {
            panel("sp-findings", heat.findings, spacing = 10.dp, header = { SectionLabel("What to fix") }) { f -> FindingRow(f) }
        }
        panel(
            "sp-pages",
            heat.pages.take(40),
            spacing = 10.dp,
            header = { SectionLabel(if (heat.days == 1) "Pages, last 24 hours" else "Pages, last ${heat.days} days") },
        ) { p -> HeatPageRow(p) }
        block("sp-read") {
            Text(readLine(heat, reading), Modifier.fillMaxWidth(), style = Theme.type.caption, color = Theme.ink3)
        }
    } else if (error != null) {
        block("sp-error") { AppUnavailable("Could not load the page timings", error, retry = retry) }
    } else {
        block("sp-loading") { LoadingRows(count = 3) }
    }
}

/** "120 visits read. Reading 40 more in the background." (heat-ui.ts renderTop and sayMore) */
private fun readLine(h: Heat, reading: Boolean): String {
    var s = Format.plural(h.visitsRead, "visit", "visits") + " read."
    if (h.pending > 0) {
        s += if (reading) " Reading " + Format.number(h.pending) + " more in the background." else " " + Format.number(h.pending) + " more not read yet."
    } else if (h.visitsTotal > h.visitsRead) {
        s += " The newest " + Format.number(h.visitsRead) + " of " + Format.number(h.visitsTotal) + "."
    }
    return s
}

/** A thing to fix: its title (red when poor), its page, its first two lines of detail. */
@Composable
private fun FindingRow(f: HeatFinding) {
    val c = Theme.colors
    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(f.shortTitle, style = Theme.type.subheadline.weight(FontWeight.Medium), color = if (f.poor) c.red else c.ink)
        if (f.route != null) Text(f.route, style = Theme.type.caption.monospaced(), color = c.ink3)
        for (d in f.detail.take(2)) Text(d, style = Theme.type.footnote, color = c.ink2)
    }
}

/** A page: its views, its three timings, and its rage clicks and clicks with no response. */
@Composable
private fun HeatPageRow(p: HeatPage) {
    val c = Theme.colors
    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(
                p.route,
                Modifier.weight(1f),
                style = Theme.type.subheadline.monospaced(),
                color = c.ink,
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis,
            )
            Spacer(Modifier.width(8.dp))
            Text(Format.plural(p.views, "view", "views"), style = Theme.type.caption, color = c.ink3)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            PaintTiming("First paint", p.fcp)
            PaintTiming("Largest paint", p.lcp)
            PaintTiming("Server", p.ttfb)
        }
        if (p.rage > 0 || p.dead > 0) {
            Text(
                listOfNotNull(
                    if (p.rage > 0) Format.plural(p.rage, "rage click", "rage clicks") else null,
                    if (p.dead > 0) Format.plural(p.dead, "click with no response", "clicks with no response") else null,
                ).joinToString(", "),
                style = Theme.type.caption,
                color = c.ink2,
            )
        }
    }
}

/**
 * One timing, coloured by its rating: poor in red, good in green, needs improvement in plain ink (amber is only ever a
 * status word's colour, Theme.kt), no data in ink3.
 */
@Composable
private fun PaintTiming(label: String, m: PaintMetric?) {
    val c = Theme.colors
    Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
        Text(label, style = Theme.type.caption2, color = c.ink3)
        Text(
            m?.let { Format.paint(it.p75) } ?: "no data",
            style = Theme.type.footnote.weight(FontWeight.SemiBold).monospacedDigit(),
            color = when {
                m == null -> c.ink3
                m.rating == "poor" -> c.red
                m.rating == "good" -> c.green
                else -> c.ink
            },
        )
    }
}

// ------------------------------------------------------------------------------------------------------- agent

private fun PageList.agentPart(stats: AppStats) {
    val agent = stats.agent
    if (!agent.any) {
        block("ag-none") {
            Notice(
                "No agent reports yet",
                text = "When your coding agent works on a finding through the GenClass MCP server, what it reproduced and fixed shows here.",
            )
        }
        return
    }
    block("ag-work") {
        Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            SectionLabel("What your coding agent did with the findings")
            // two a row, so a word like "Reproduced" fits on a narrow phone
            TileGrid(spacing = 12.dp) {
                TileRow(spacing = 10.dp) {
                    Cell { StatTile("Found", Format.number(agent.found)) }
                    Cell { StatTile("Reproduced", Format.number(agent.reproduced)) }
                }
                TileRow(spacing = 10.dp) {
                    Cell { StatTile("Fixed", Format.number(agent.fixed), tint = Theme.green) }
                    Cell { StatTile("Open", Format.number(agent.open)) }
                }
            }
            val last = agent.last
            if (last != null) Text("Last report " + Format.ago(last), style = Theme.type.caption, color = Theme.ink3)
        }
    }
}
