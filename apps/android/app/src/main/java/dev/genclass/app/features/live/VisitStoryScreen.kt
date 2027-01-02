// One visit as a story: the pages the visitor opened and what they did on each, a line per step, with what went wrong
// marked (GET /api/cli/watch/story). While the visitor is still on the site the story is asked for again every few
// seconds, so new steps appear as they happen. The port of apps/ios/GenClass/Features/Live/VisitStoryView.swift.
//
// Invariants:
// - The sentences are the server's (telemetry-worker/src/watch-story.ts), shown as text. The story holds no typed
//   value and no copy of the page: this screen cannot show what a visitor typed.
// - Opened over a tab's first page (Overview's Visits part, Live's lists) by the shell; it belongs to the app it was
//   opened in, and the shell closes it when the current app changes. Back (the system gesture, or the arrow in the
//   bar) calls `onBack`.
// - It asks again only while the visit is live, `inFront` (its tab is in front and it is the page on top) and the app
//   is in front (isAppInFront). A hidden tab asks nothing.
// - Views stay still: a new step moves the page to the end only when the person is already at the end; otherwise one
//   button says how many new steps there are, and a tap on it goes there. A failed ask keeps the story on screen.
// - "Live" is said only while the last answer about who is on the site is fresh and its ask did not fail; the page
//   redraws once when that answer gets old (LiveClock), never on a ticking timer.
// - A server that repeats a page or a step cannot make two lazy items with one key: pages are keyed by their place in
//   the story, steps by their page and their own place.

package dev.genclass.app.features.live

import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListLayoutInfo
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.automirrored.outlined.Logout
import androidx.compose.material.icons.outlined.AdsClick
import androidx.compose.material.icons.outlined.Checklist
import androidx.compose.material.icons.outlined.Circle
import androidx.compose.material.icons.outlined.Dangerous
import androidx.compose.material.icons.outlined.DarkMode
import androidx.compose.material.icons.outlined.Keyboard
import androidx.compose.material.icons.outlined.LightMode
import androidx.compose.material.icons.outlined.OpenInFull
import androidx.compose.material.icons.outlined.SmartDisplay
import androidx.compose.material.icons.outlined.SwapVert
import androidx.compose.material.icons.outlined.TouchApp
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.ApiError
import dev.genclass.app.core.Format
import dev.genclass.app.core.Place
import dev.genclass.app.core.Session
import dev.genclass.app.core.Store
import dev.genclass.app.core.StoryPage
import dev.genclass.app.core.StoryStep
import dev.genclass.app.core.Visit
import dev.genclass.app.core.VisitProblem
import dev.genclass.app.core.VisitStory
import dev.genclass.app.ui.Cell
import dev.genclass.app.ui.CluksClearance
import dev.genclass.app.ui.DateWords
import dev.genclass.app.ui.LiveClock
import dev.genclass.app.ui.LoadingRows
import dev.genclass.app.ui.LocalAppScope
import dev.genclass.app.ui.LocalSession
import dev.genclass.app.ui.LocalStore
import dev.genclass.app.ui.Notice
import dev.genclass.app.ui.OpenRow
import dev.genclass.app.ui.PagePadding
import dev.genclass.app.ui.Screen
import dev.genclass.app.ui.StatTile
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.TileGrid
import dev.genclass.app.ui.TileRow
import dev.genclass.app.ui.TopBar
import dev.genclass.app.ui.TopBarTitle
import dev.genclass.app.ui.isAppInFront
import dev.genclass.app.ui.monospaced
import dev.genclass.app.ui.monospacedDigit
import dev.genclass.app.ui.panel
import dev.genclass.app.ui.pressable
import dev.genclass.app.ui.rememberOpenLink
import dev.genclass.app.ui.weight
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.net.URI
import java.time.Instant
import kotlin.math.max

/** how often a live visit's story is asked for again (Swift: 5 s) */
private const val EVERY_MS = 5_000L

/**
 * Visit `rec` of app `appId`. `inFront`: its tab is in front and it is the page on top (ask the server only then).
 * `onBack` closes it.
 */
@Composable
fun VisitStoryScreen(appId: String, rec: String, inFront: Boolean, onBack: () -> Unit) {
    val store = LocalStore.current
    val session = LocalSession.current
    val appScope = LocalAppScope.current
    val model = remember(appId, rec) { StoryModel(appId, rec, session, store) }
    val list = rememberLazyListState()
    // scrolling needs the screen's frame clock: it runs in the screen's scope, not the app's
    val scroll = rememberCoroutineScope()
    // the end is "on screen" a little before it is reached, as on the iPhone (40 points of slack)
    val slack = with(LocalDensity.current) { 40.dp.roundToPx() }
    val atEnd = remember(list, slack) { derivedStateOf { isAtEnd(list.layoutInfo, slack) } }
    val appInFront = isAppInFront()
    val asking = inFront && appInFront

    LaunchedEffect(model, asking) {
        if (!asking) return@LaunchedEffect
        // back in front: an ended visit's story does not change, only a live one is asked for again
        if (model.story == null || model.live) model.load { atEnd.value }
        while (model.live) {
            delay(EVERY_MS)
            store.loadVisits(appId)
            model.load { atEnd.value }
        }
    }
    // a live visit grew while the person was at the end: follow it there, once the new steps are laid out
    val follow = model.follow
    LaunchedEffect(follow) {
        if (follow == 0) return@LaunchedEffect
        withFrameNanos { }
        val last = list.layoutInfo.totalItemsCount - 1
        if (last >= 0) list.animateScrollToItem(last)
    }
    // the person reached the end: the steps it had are seen
    val reachedEnd = atEnd.value
    LaunchedEffect(reachedEnd) {
        if (reachedEnd && model.unseen > 0) model.unseen = 0
    }

    // drawn again once when the answer about who is on the site stops being "now", never on a ticking timer
    LiveClock(until = store.liveUntil(appId)) { now ->
        val live = model.shownLive(now)
        Screen(topBar = { TopBar(title = { TopBarTitle(if (live) "Live visit" else "Visit") }, onBack = onBack) }) {
            val story = model.story
            val error = model.error
            val visit = story?.visit ?: store.visits[appId]?.visits?.firstOrNull { it.rec == rec }
            val pageSteps = remember(story) { story?.let { s -> s.pages.map { stepsOf(it, s) } } ?: emptyList() }
            val site = session.siteName

            LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PagePadding) {
                val blocks = Blocks()
                when {
                    story != null -> {
                        val headTop = blocks.next()
                        item(key = "header") { Header(visit, story, live, Modifier.padding(top = headTop)) }
                        if (story.problems.isNotEmpty()) {
                            val top = blocks.next()
                            item(key = "problems") { Problems(story.problems, Modifier.padding(top = top)) }
                        }
                        val unreadable = story.error
                        if (unreadable != null && story.steps.isEmpty()) {
                            val top = blocks.next()
                            item(key = "unreadable") {
                                Notice("This visit cannot be read just now", Modifier.padding(top = top), text = unreadable)
                            }
                        }
                        story.pages.forEachIndexed { i, page ->
                            val steps = pageSteps.getOrElse(i) { emptyList() }
                            val top = blocks.next()
                            item(key = "p:$i") {
                                PageHead(
                                    page,
                                    last = steps.isEmpty(),
                                    modifier = Modifier
                                        .animateItem(fadeInSpec = tween(250), placementSpec = null, fadeOutSpec = null)
                                        .padding(top = top),
                                )
                            }
                            itemsIndexed(steps, key = { _, s -> "s:$i:${s.index}" }) { j, s ->
                                StepLine(
                                    s,
                                    last = j == steps.lastIndex,
                                    modifier = Modifier.animateItem(fadeInSpec = tween(250), placementSpec = null, fadeOutSpec = null),
                                )
                            }
                        }
                        if (story.cut) {
                            val top = blocks.next()
                            item(key = "cut") {
                                Text(
                                    "This visit is longer than a story holds. The rest is in the recording.",
                                    Modifier.padding(top = top).fillMaxWidth().wrapContentWidth(Alignment.CenterHorizontally),
                                    style = Theme.type.footnote,
                                    color = Theme.ink3,
                                )
                            }
                        }
                        val url = story.dashboardURL
                        if (url != null) {
                            val top = blocks.next()
                            item(key = "recording") { RecordingLink(url, site, Modifier.padding(top = top)) }
                        }
                        // the end of the story: whether it is on screen decides whether a new step is followed there
                        item(key = "end") { Spacer(Modifier.fillMaxWidth().height(1.dp)) }
                    }
                    error != null -> item(key = "error") {
                        Notice(
                            "Could not load this visit",
                            text = error.line,
                            action = if (error.isFinal) null else "Try again",
                        ) { appScope.launch { model.load { atEnd.value } } }
                    }
                    else -> item(key = "loading") { LoadingRows(count = 3) }
                }
            }

            val unseen = model.unseen
            if (unseen > 0) {
                Box(
                    Modifier
                        .align(Alignment.BottomCenter)
                        // above the raised Cluks button, which stands over the bottom of the page
                        .padding(bottom = 12.dp + CluksClearance)
                        .pressable(onClickLabel = "Goes to the newest step") {
                            scroll.launch {
                                val last = list.layoutInfo.totalItemsCount - 1
                                if (last >= 0) list.animateScrollToItem(last)
                            }
                            model.unseen = 0
                        }
                        .heightIn(min = 40.dp)
                        .background(Theme.green, Theme.shape)
                        .padding(horizontal = 16.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        Format.plural(unseen, "new step", "new steps"),
                        style = Theme.type.subheadline.weight(FontWeight.SemiBold),
                        color = Theme.onGreen,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

/**
 * The story of one visit and the asking for it. Lives as long as the page (remembered per app and visit); its state is
 * Compose state, read and written on the main thread.
 */
@Stable
private class StoryModel(val appId: String, val rec: String, private val session: Session, private val store: Store) {
    var story: VisitStory? by mutableStateOf(null)
        private set

    /** why the story did not come, while there is none to show (a failed ask keeps a story on screen) */
    var error: ApiError? by mutableStateOf(null)
        private set

    /** steps that arrived while the person was reading further up */
    var unseen: Int by mutableIntStateOf(0)

    /** moved on each time a live visit grew while the person was at the end: the page follows it there */
    var follow: Int by mutableIntStateOf(0)
        private set

    /** the visitor is on the site, as the last answer says (it keeps the asking going) */
    val live: Boolean get() = store.visits[appId]?.live?.contains(rec) ?: false

    /** "Live" only while that answer is fresh (Store.liveFor) and its ask did not fail: never an old "Live" on screen. */
    fun shownLive(now: Instant): Boolean =
        live && store.livePollError(appId) == null && Store.isLive(store.visitsAt[appId], now)

    /**
     * Asks for the story. `atEnd` says whether the end of the story is on screen, read before the new steps are laid
     * out: a live visit that grew is followed there only then, else its new steps are counted (`unseen`). A 401 ends
     * the session; a request this screen stopped waiting for (it went away) is nothing to show.
     */
    suspend fun load(atEnd: () -> Boolean) {
        val s = try {
            session.api.story(appId, rec)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            val err = ApiError.of(e) ?: return
            if (err.kind == ApiError.Kind.SignedOut) {
                session.sessionEnded()
            } else if (story == null) {
                error = err
            }
            return
        }
        val before = story?.steps?.size ?: 0
        val following = atEnd()
        if (story != s) story = s
        if (error != null) error = null
        val now = s.steps.size
        // a live visit grew: follow it only when the person is at the end, else say so in one line
        if (live && before > 0 && now > before) {
            if (following) follow += 1 else unseen += now - before
        }
    }
}

/** The steps that happened while a page was in front (the first page also has those before it). */
private fun stepsOf(page: StoryPage, story: VisitStory): List<StoryStep> {
    val next = story.pages.firstOrNull { it.index == page.index + 1 }?.atMs ?: Int.MAX_VALUE
    return story.steps.filter { s ->
        if (page.index == 0) s.atMs < next else s.atMs >= page.atMs && s.atMs < next
    }
}

/**
 * Whether the end of the list (its last item, the end marker) is on screen or within `slack` pixels under it. The
 * marker follows the item before it with no space, so that item's bottom is where the marker starts.
 */
private fun isAtEnd(info: LazyListLayoutInfo, slack: Int): Boolean {
    val total = info.totalItemsCount
    if (total == 0) return false
    val seen = info.visibleItemsInfo
    val end = seen.lastOrNull { it.index == total - 1 }?.offset
        ?: seen.lastOrNull()?.takeIf { it.index == total - 2 }?.let { it.offset + it.size }
        ?: return false
    return end <= info.viewportEndOffset + slack
}

/** "Desktop", "Mobile": each word with a capital and the rest small, as Swift's `capitalized`. */
private fun capitalized(s: String): String =
    s.split(' ').joinToString(" ") { w -> w.lowercase().replaceFirstChar { it.titlecase() } }

@Composable
private fun Header(visit: Visit?, story: VisitStory, live: Boolean, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val device = capitalized(visit?.device ?: story.pages.firstOrNull()?.device ?: "")
    Column(modifier.panel(padding = 16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            val country = visit?.country
            if (country != null) Text(Place.flag(country), style = Theme.type.title2)
            Text(
                visit?.place ?: "A visitor",
                Modifier.weight(1f).semantics { heading() },
                style = Theme.type.title3.weight(FontWeight.SemiBold),
                color = Theme.ink,
            )
            if (live) LiveLabel()
        }
        // two a row, so "12 min 40 s" and "On the site" fit on a narrow phone and at larger text sizes
        TileGrid(spacing = 12.dp) {
            TileRow(spacing = 10.dp) {
                Cell { StatTile("On the site", Format.length(max(story.lengthMs, visit?.durationMs ?: 0))) }
                Cell { StatTile("Pages", Format.number(max(story.pages.size, visit?.pages ?: 0))) }
            }
            TileRow(spacing = 10.dp) {
                Cell { StatTile("Clicks", Format.number(max(story.pages.sumOf { it.clicks }, visit?.clicks ?: 0))) }
                Cell { StatTile("Device", if (device.isEmpty()) "Unknown" else device) }
            }
        }
        val started = visit?.started
        if (started != null) {
            // the day and the time, each in the phone's own way (the time follows its 12 or 24 hour setting), joined
            // with "at" as the iPhone's `.formatted(date: .abbreviated, time: .shortened)` reads: "Dec 5, 2026 at 1:40 AM"
            val day = DateWords.date(started)
            val time = DateWords.time(context, started)
            val words = if (day.isEmpty()) null else if (time.isEmpty()) day else "$day at $time"
            if (words != null) Text("Started $words", style = Theme.type.caption, color = Theme.ink3)
        }
    }
}

@Composable
private fun Problems(list: List<VisitProblem>, modifier: Modifier = Modifier) {
    val line = with(LocalDensity.current) { Theme.type.subheadline.lineHeight.toDp() }
    Column(
        modifier
            .fillMaxWidth()
            .background(Theme.redTint, Theme.shape)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            "What went wrong",
            Modifier.semantics { heading() },
            style = Theme.type.footnote.weight(FontWeight.SemiBold),
            color = Theme.red,
        )
        for (p in list.take(8)) {
            Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                // as tall as the first line of words, so the mark sits beside it
                Box(Modifier.width(18.dp).height(line), contentAlignment = Alignment.Center) {
                    Icon(problemIcon(p.kind), contentDescription = null, tint = Theme.red, modifier = Modifier.size(14.dp))
                }
                Column(Modifier.weight(1f).alignByBaseline(), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                    Text(p.line, style = Theme.type.subheadline, color = Theme.ink)
                    val route = p.route
                    if (route != null) Text(route, style = Theme.type.caption.monospaced(), color = Theme.ink3)
                }
                if (p.count > 1) {
                    Text(
                        "×${p.count}",
                        Modifier.alignByBaseline(),
                        style = Theme.type.caption.weight(FontWeight.SemiBold).monospacedDigit(),
                        color = Theme.ink2,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

/** A page's first part: its address and what happened on it, the start of its panel (TalkBack: a heading). */
@Composable
private fun PageHead(page: StoryPage, last: Boolean, modifier: Modifier = Modifier) {
    Column(
        modifier
            .panelPart(top = true, bottom = last)
            .padding(start = 14.dp, end = 14.dp, top = 14.dp, bottom = if (last) 14.dp else 0.dp)
            .semantics(mergeDescendants = true) { heading() },
        verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Text(
            page.route,
            style = Theme.type.subheadline.monospaced().weight(FontWeight.SemiBold),
            color = Theme.ink,
            maxLines = 1,
            overflow = TextOverflow.MiddleEllipsis,
        )
        Text(pageFacts(page), style = Theme.type.caption, color = Theme.ink3)
    }
}

/** "stayed 40 s · 3 clicks · first paint 1.3 s · 2 rage clicks" */
private fun pageFacts(page: StoryPage): String {
    val out = mutableListOf("stayed " + Format.length(page.stayedMs), Format.plural(page.clicks, "click", "clicks"))
    page.fcp?.let { out.add("first paint " + Format.paint(it)) }
    page.lcp?.let { out.add("largest paint " + Format.paint(it)) }
    if (page.rage > 0) out.add(Format.plural(page.rage, "rage click", "rage clicks"))
    if (page.dead > 0) out.add(Format.plural(page.dead, "click with no response", "clicks with no response"))
    if (page.errors > 0) out.add(Format.plural(page.errors, "error", "errors"))
    return out.joinToString(" · ")
}

/** One step of a page's panel: when, its mark, and the server's sentence; red when something went wrong. */
@Composable
private fun StepLine(step: StoryStep, last: Boolean, modifier: Modifier = Modifier) {
    val problem = step.isProblem
    val line = with(LocalDensity.current) { Theme.type.subheadline.lineHeight.toDp() }
    Row(
        modifier
            .panelPart(top = false, bottom = last)
            .padding(start = 14.dp, end = 14.dp, top = 10.dp, bottom = if (last) 14.dp else 0.dp)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            Format.clock(step.atMs),
            Modifier.widthIn(min = 40.dp).alignByBaseline(),
            style = Theme.type.caption.monospaced(),
            color = Theme.ink3,
            textAlign = TextAlign.End,
            maxLines = 1,
        )
        Box(Modifier.width(16.dp).height(line), contentAlignment = Alignment.Center) {
            Icon(
                stepIcon(step.kind),
                // red says it to the eye; TalkBack hears it
                contentDescription = if (problem) "Problem" else null,
                tint = if (problem) Theme.red else Theme.ink3,
                modifier = Modifier.size(13.dp),
            )
        }
        Text(
            step.text,
            Modifier.weight(1f).alignByBaseline(),
            style = Theme.type.subheadline,
            color = if (problem) Theme.red else Theme.ink,
        )
    }
}

/** "Watch the recording": the whole panel opens the visit's recording in the dashboard, in the phone's browser. */
@Composable
private fun RecordingLink(url: URI, site: String, modifier: Modifier = Modifier) {
    val open = rememberOpenLink()
    Box(
        modifier
            .clip(Theme.shape)
            .clickable(onClickLabel = "Opens in the browser", role = Role.Button) { open(url) }
            .panel(),
    ) {
        OpenRow("Watch the recording", detail = "Plays in the dashboard on $site", icon = Icons.Outlined.SmartDisplay)
    }
}

/** A step's mark (the iPhone's SF Symbols, as Material icons). */
private fun stepIcon(kind: String): ImageVector = when (kind) {
    "open", "go" -> Icons.AutoMirrored.Outlined.ArrowForward
    "click" -> Icons.Outlined.AdsClick
    "type" -> Icons.Outlined.Keyboard
    "pick" -> Icons.Outlined.Checklist
    "scroll" -> Icons.Outlined.SwapVert
    "resize" -> Icons.Outlined.OpenInFull
    "rage" -> Icons.Outlined.TouchApp
    "error" -> Icons.Outlined.Dangerous
    "finding" -> Icons.Outlined.WarningAmber
    "away" -> Icons.Outlined.DarkMode
    "back" -> Icons.Outlined.LightMode
    "leave" -> Icons.AutoMirrored.Outlined.Logout
    else -> Icons.Outlined.Circle
}

/** A problem's mark: rage clicks, a JavaScript error, or a GenClass finding. */
private fun problemIcon(kind: String): ImageVector = when (kind) {
    "rage" -> Icons.Outlined.TouchApp
    "error" -> Icons.Outlined.Dangerous
    else -> Icons.Outlined.WarningAmber
}
