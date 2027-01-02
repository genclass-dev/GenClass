// Live: who is on the current app's site right now, and what each of them is doing. The app asks genclass.dev every
// few seconds while this tab is in front (GET /api/cli/watch), so a visitor appears within moments of arriving; opening
// one shows the visit as it happens, a line per thing they do. The port of
// apps/ios/GenClass/Features/Live/LiveView.swift.
//
// Invariants:
// - One app: the current app (Store.currentApp), the same as Overview's. Its name at the top switches it (AppSwitcher)
//   for every tab at once. Nothing here counts visitors across apps.
// - It asks only while this page is on screen (`active`: its tab is in front with no visit open over it) and the app is
//   in front (isAppInFront). Nothing is asked in the background, and it stops on an answer that asking again cannot
//   change (ApiError.isFinal) until a pull clears it.
// - "Now" is said only while the asking works and its last answer is fresh (Store.liveFor): when the last ask failed,
//   or the answer is older than that, the list stays (views stay still) without the Live label and with its time;
//   after a failed ask one line says since when it is not updated and why. The page redraws once when the answer gets
//   old (LiveClock), never on a ticking timer.
// - Without a current app it says why in the words every tab uses (NoCurrentApp), and a pull asks for the apps again.
// - It shows what the dashboard's Live Watch lets this account see, under the app's plan: an app whose plan has no
//   Live Watch shows its recorded visits and the server's own line about the plan; an app past the apps its plan
//   covers says that.
// - A visitor is a device, a place and what they did. The recorder masks what they type before it leaves their
//   browser; nothing here could show it.
// - Opening a visit goes through `onOpenVisit`: the shell opens it over this page, in this tab.

package dev.genclass.app.features.live

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.genclass.app.core.ApiError
import dev.genclass.app.core.Format
import dev.genclass.app.core.Store
import dev.genclass.app.core.Visit
import dev.genclass.app.core.VisitList
import dev.genclass.app.ui.AppTitle
import dev.genclass.app.ui.AppUnavailable
import dev.genclass.app.ui.DateWords
import dev.genclass.app.ui.LiveClock
import dev.genclass.app.ui.LoadingRows
import dev.genclass.app.ui.LocalAppScope
import dev.genclass.app.ui.LocalSession
import dev.genclass.app.ui.LocalStore
import dev.genclass.app.ui.NoCurrentApp
import dev.genclass.app.ui.Notice
import dev.genclass.app.ui.PagePadding
import dev.genclass.app.ui.PlanLine
import dev.genclass.app.ui.RefreshBox
import dev.genclass.app.ui.Screen
import dev.genclass.app.ui.SectionLabel
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.TopBar
import dev.genclass.app.ui.VisitRow
import dev.genclass.app.ui.isAppInFront
import dev.genclass.app.ui.monospacedDigit
import dev.genclass.app.ui.panel
import dev.genclass.app.ui.weight
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant

/** how often the list is asked for while the page is on screen (Swift: `every`, 5 s) */
private const val EVERY_MS = 5_000L

/**
 * The Live tab's first page. `active`: this tab is in front and no visit is open over it (ask the server only then).
 * `onOpenVisit(app, rec)` opens a visit over it, in this tab.
 */
@Composable
fun LiveScreen(active: Boolean, onOpenVisit: (appId: String, rec: String) -> Unit) {
    val store = LocalStore.current
    val session = LocalSession.current
    val current = store.currentApp?.id
    val sample = session.isSample
    val appInFront = isAppInFront()
    val on = active && appInFront && !sample
    // the last ask had an answer that asking again cannot change: no asking until a pull clears it (a pull whose
    // answer clears it changes this key, and the asking starts again)
    val stopped = current?.let { store.visitsErrors[it]?.isFinal == true } ?: false

    LaunchedEffect(current, on, stopped) {
        if (!on || current == null || stopped) return@LaunchedEffect
        while (true) {
            store.loadVisits(current)
            // an answer that asking again cannot change (the app past its plan, gone): a pull asks again
            if (store.visitsErrors[current]?.isFinal == true) return@LaunchedEffect
            delay(EVERY_MS)
        }
    }

    Screen(topBar = { TopBar(title = { AppTitle("Live") }) }) {
        // without an app, a pull asks for the list of apps again
        RefreshBox(onRefresh = { if (current != null) store.loadVisits(current) else store.refresh() }) {
            // drawn again once when the last answer stops being "now" (Store.liveFor), never on a ticking timer
            LiveClock(until = if (current != null && !sample) store.liveUntil(current) else null) { now ->
                LiveBody(current = current, sample = sample, now = now, onOpenVisit = onOpenVisit)
            }
        }
    }
}

@Composable
private fun LiveBody(current: String?, sample: Boolean, now: Instant, onOpenVisit: (appId: String, rec: String) -> Unit) {
    val store = LocalStore.current
    val session = LocalSession.current
    val scope = LocalAppScope.current
    val context = LocalContext.current

    val list = current?.let { store.visits[it] }
    val lists = remember(list) { list?.let { LiveLists(it) } }
    val error = current?.let { store.visitsErrors[it] }
    // the last ask failed: what is shown is from before it, never "now"
    val failed = current?.let { store.livePollError(it) }
    val at = current?.let { store.visitsAt[it] }
    // "now" only while the last answer is fresh and its ask did not fail (an ask still on its way after the tab came
    // back, or one that hangs, leaves the list as it was at its time)
    val fresh = failed == null && Store.isLive(at, now)
    val since: String? = at?.let { DateWords.time(context, it).ifEmpty { null } }
    val atWords = since?.let { " at $it" } ?: ""

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PagePadding) {
        val blocks = Blocks()
        when {
            sample -> item(key = "sample") {
                Notice(
                    "Watch your site live",
                    text = "With your own app, this tab shows who is on your site right now and what each visitor is doing, as it happens.",
                    action = "Sign in",
                ) { session.leaveSample() }
            }
            // the list of apps could not load, is on its way, or is empty: the same words on every tab
            current == null -> item(key = "no-app") { NoCurrentApp(then = "Its visitors show here live once it is set up.") }
            list != null && lists != null -> {
                val countTop = blocks.next()
                item(key = "count") {
                    CountPanel(list, lists.live.size, fresh, atWords, since, failed, Modifier.padding(top = countTop))
                }
                if (list.live == null) {
                    val top = blocks.next()
                    item(key = "plan") {
                        PlanLine(
                            "Live Watch comes with " + (list.upgradePlan ?: "a paid plan") + "." +
                                (if (list.visits.isEmpty()) "" else " Your recorded visits are below."),
                            list.upgradeURL,
                            Modifier.padding(top = top),
                        )
                    }
                } else if (lists.live.isEmpty()) {
                    if (fresh) {
                        val top = blocks.next()
                        item(key = "nobody") {
                            Text(
                                "Nobody is on the site this minute. This list fills in as visitors arrive.",
                                Modifier.padding(top = top).fillMaxWidth().padding(horizontal = 2.dp),
                                style = Theme.type.subheadline,
                                color = Theme.ink2,
                            )
                        }
                    }
                } else {
                    visitRows(
                        title = if (fresh) "On the site now" else "On the site$atWords",
                        section = "live",
                        rows = lists.live,
                        live = fresh,
                        top = blocks.next(),
                    ) { rec -> onOpenVisit(current, rec) }
                }
                if (lists.earlier.isNotEmpty()) {
                    visitRows(title = "Earlier visits", section = "earlier", rows = lists.earlier, live = false, top = blocks.next()) { rec ->
                        onOpenVisit(current, rec)
                    }
                }
                if (list.visits.isEmpty() && list.live != null) {
                    val top = blocks.next()
                    item(key = "none-recorded") {
                        Text(
                            "No visit has been recorded yet. Live Watch starts with the first visitor after it is turned on for this app.",
                            Modifier.padding(top = top).fillMaxWidth().padding(horizontal = 2.dp),
                            style = Theme.type.footnote,
                            color = Theme.ink3,
                        )
                    }
                }
            }
            error != null -> item(key = "error") {
                AppUnavailable("Could not load the live view", error) { scope.launch { store.loadVisits(current) } }
            }
            else -> item(key = "loading") { LoadingRows(count = 3) }
        }
    }
}

/**
 * How many are on the site: the count in green while it is "now", what it counts, "Live" while fresh, and, after a
 * failed ask, since when it is not updated and why. `count` is the visitors listed as on the site now.
 */
@Composable
private fun CountPanel(list: VisitList, count: Int, fresh: Boolean, atWords: String, since: String?, failed: ApiError?, modifier: Modifier) {
    val noun = if (count == 1) "visitor on your site" else "visitors on your site"
    // a plan without Live Watch has no count: a dash, not a zero
    val shown: Int? = if (list.live == null) null else count
    val tint = if (count == 0 || !fresh) Theme.ink else Theme.green
    val big = Theme.type.largeTitle.copy(fontSize = 56.sp, lineHeight = 64.sp).weight(FontWeight.Bold).monospacedDigit()
    Column(modifier.panel(padding = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            val words = if (shown == null) "–" else Format.number(shown)
            // AnimatedContent reports no baseline: an unseen copy of the number gives the box its size and the words
            // beside it their baseline (the iPhone's `.firstTextBaseline`), and the shown number is drawn over it
            Box(Modifier.alignByBaseline()) {
                Text(words, Modifier.alpha(0f).clearAndSetSemantics {}, style = big, maxLines = 1)
                // the number rolls up or down to its new value, as the iPhone's numeric text does
                AnimatedContent(
                    targetState = shown,
                    modifier = Modifier.matchParentSize(),
                    transitionSpec = {
                        val dir = if ((targetState ?: 0) >= (initialState ?: 0)) 1 else -1
                        (
                            (slideInVertically(tween(250)) { h -> dir * h / 2 } + fadeIn(tween(250))) togetherWith
                                (slideOutVertically(tween(250)) { h -> -dir * h / 2 } + fadeOut(tween(250)))
                            ).using(SizeTransform(clip = false))
                    },
                    label = "visitors",
                ) { n ->
                    Text(if (n == null) "–" else Format.number(n), style = big, color = tint, maxLines = 1, softWrap = false)
                }
            }
            Column(Modifier.alignByBaseline(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    noun + (if (fresh) " now" else atWords),
                    style = Theme.type.subheadline.weight(FontWeight.Medium),
                    color = Theme.ink,
                )
                if (list.live != null && fresh) LiveLabel()
            }
        }
        if (failed != null) {
            Text(
                "Not updated" + (since?.let { " since $it" } ?: "") + ". " + failed.line,
                style = Theme.type.footnote,
                color = Theme.ink2,
            )
        }
    }
}

/**
 * A titled panel of visits, one lazy item per visit (the list can be long), each opening its story. `live`: the
 * visitors are on the site now (green, "now"). `section` keeps the label's key apart from the other list's; a visit's
 * key is its recording, so one that leaves the site moves to the earlier list as the same row.
 */
private fun LazyListScope.visitRows(
    title: String,
    section: String,
    rows: List<Visit>,
    live: Boolean,
    top: Dp,
    open: (rec: String) -> Unit,
) {
    item(key = "label:$section") {
        SectionLabel(
            title,
            Modifier
                .padding(top = top)
                .panelPart(top = true, bottom = false)
                .padding(start = 14.dp, end = 14.dp, top = 14.dp),
        )
    }
    itemsIndexed(rows, key = { _, v -> "v:" + v.rec }) { i, v ->
        val last = i == rows.lastIndex
        Column(
            Modifier
                .animateItem(fadeInSpec = tween(250), placementSpec = null, fadeOutSpec = null)
                .panelPart(top = false, bottom = last)
                .padding(start = 14.dp, end = 14.dp, top = 4.dp, bottom = if (last) 14.dp else 0.dp),
        ) {
            VisitRow(v, live = live) { open(v.rec) }
            if (!last) {
                Spacer(Modifier.height(4.dp))
                HorizontalDivider(color = Theme.rule)
            }
        }
    }
}
