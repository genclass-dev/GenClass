// The current app's problems (Store.currentApp; the owner, 2026-12-04: the phone is about one app at a time): every
// kind of problem in the period, the most frequent first, each with the pages it happened on, what it means and how it
// is usually fixed. The same list as the dashboard's "Problems found" (telemetry-worker/src/pages.ts problemList,
// whereFor), then its possible issues and its errors. The port of apps/ios/GenClass/Features/Problems/ProblemsView.swift.
//
// Invariants:
// - One app: the AppSwitcher at the top changes it for every tab. Nothing here adds anything up across apps.
// - "Problems" is the page's large title, the first row of the list (it scrolls away, as the iPhone's large
//   navigation title does); the bar above holds only the AppSwitcher, which shows nothing without a current app.
// - The period is Store.range, the same as Overview's: the menu here changes it for both.
// - Whether there are problems is decided from the totals (found + measured checks, pages.ts problemsOf), never from
//   the lists: a list can be empty while the totals are not (problems that came without a page, a plan's monthly
//   limit), and then the screen says why, never "No problems".
// - Every number is the server's: a kind's count is detect_diagnosis or check_kind, a page's is the per-page list.
// - How to fix a kind is left out when the app's plan leaves it out (`locked.prompts`), as the dashboard does
//   (pages.ts FIXLOCK): what it means is shown instead, with the plan that has the fix.
// - An app that has sent nothing yet has no status word: it waits for its first page load, in plain ink.
// - Older numbers stay on screen when a refresh fails, with one line saying so (views stay still).
// - A list the server sends is drawn lazily and never keyed by its own names, so a name sent twice cannot break the page.

package dev.genclass.app.features.problems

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.OpenInBrowser
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.Impact
import dev.genclass.app.core.ApiError
import dev.genclass.app.core.AppStats
import dev.genclass.app.core.Format
import dev.genclass.app.core.Issue
import dev.genclass.app.core.IssueKind
import dev.genclass.app.core.Kinds
import dev.genclass.app.core.PlanLock
import dev.genclass.app.core.ProblemsLimit
import dev.genclass.app.core.Verdict
import dev.genclass.app.ui.RecordedLine
import dev.genclass.app.ui.AppSwitcher
import dev.genclass.app.ui.AppUnavailable
import dev.genclass.app.ui.DateWords
import dev.genclass.app.ui.LoadingRows
import dev.genclass.app.ui.LocalAppScope
import dev.genclass.app.ui.LocalSession
import dev.genclass.app.ui.LocalStore
import dev.genclass.app.ui.NoCurrentApp
import dev.genclass.app.ui.Notice
import dev.genclass.app.ui.OpenRow
import dev.genclass.app.ui.PagePadding
import dev.genclass.app.ui.PlanLine
import dev.genclass.app.ui.RangeMenu
import dev.genclass.app.ui.RefreshBox
import dev.genclass.app.ui.SampleBanner
import dev.genclass.app.ui.Screen
import dev.genclass.app.ui.SectionLabel
import dev.genclass.app.ui.StatusWord
import dev.genclass.app.ui.TextLink
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.TopBar
import dev.genclass.app.ui.monospaced
import dev.genclass.app.ui.monospacedDigit
import dev.genclass.app.ui.panel
import dev.genclass.app.ui.rememberOpenLink
import dev.genclass.app.ui.weight
import kotlinx.coroutines.launch
import java.time.Instant

/** The Problems tab's first page. */
@Composable
fun ProblemsScreen() {
    val store = LocalStore.current
    val session = LocalSession.current
    val scope = LocalAppScope.current
    val open = rememberOpenLink()
    val current = store.currentApp
    val range = store.range
    // the current app's numbers for the period, when another tab has not asked for them yet (a new pick, a new
    // period): the loader skips numbers already in and waits for a load already running
    LaunchedEffect(current?.id, range) {
        current?.id?.let { store.loadStats(it, range) }
    }
    val stats = store.currentStats
    val statsError = store.currentStatsError
    val notNewer = statsError ?: store.overviewError
    val lastRefresh = store.lastRefresh
    Screen(
        topBar = {
            TopBar(
                title = { AppSwitcher() },
                actions = { RangeMenu(range, onSelect = { store.range = it }) },
            )
        },
    ) {
        RefreshBox(onRefresh = { store.refresh() }) {
            LazyColumn(
                Modifier.fillMaxSize(),
                contentPadding = PagePadding,
                verticalArrangement = Arrangement.spacedBy(Theme.gap),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                item(key = "title") {
                    Text(
                        "Problems",
                        Modifier.fillMaxWidth().semantics { heading() },
                        style = Theme.type.largeTitle.weight(FontWeight.Bold),
                        color = Theme.ink,
                    )
                }
                if (session.isSample) item(key = "sample") { SampleBanner() }
                if (current == null) {
                    item(key = "no-app") { NoCurrentApp(then = "Its problems show here once it sends its first page load.") }
                } else if (stats != null) {
                    appProblems(stats, stats.promptsLock)
                    if (notNewer != null) {
                        item(key = "not-updated") {
                            Text(notUpdated(lastRefresh, notNewer), Modifier.fillMaxWidth(), style = Theme.type.footnote, color = Theme.ink2)
                        }
                    }
                    val url = stats.dashboardURL ?: current.dashboardURL
                    if (url != null) {
                        item(key = "dashboard") {
                            OpenRow(
                                "Open the full dashboard",
                                Modifier.padding(top = 6.dp).clip(Theme.shape).clickable(role = Role.Button) { open(url) }.panel(),
                                detail = "On ${session.siteName}, in your browser",
                                icon = Icons.Outlined.OpenInBrowser,
                            )
                        }
                    }
                } else if (statsError != null) {
                    // the Overview's own words for the same failure: a lock with its plan, a gone app, or Try again
                    item(key = "unavailable") {
                        AppUnavailable("Could not load this app's problems", statsError) {
                            scope.launch { store.loadStats(current.id, range, force = true) }
                        }
                    }
                } else {
                    item(key = "loading") { LoadingRows() }
                }
            }
        }
    }
}

/** "Updated 2 hours ago. No connection to GenClass. ...": older numbers on screen, and why they are not newer. */
private fun notUpdated(lastRefresh: Instant?, e: ApiError): String =
    (lastRefresh?.let { "Updated " + Format.ago(it) + ". " } ?: "Not updated. ") + e.line

// ------------------------------------------------------------------------------------------------ one app's problems

/**
 * One app's problems for the period, from its numbers, as rows of the page (Swift's AppProblems).
 * @param promptsLock the app's plan leaves out how to fix each problem (`locked.prompts`)
 */
private fun LazyListScope.appProblems(stats: AppStats, promptsLock: PlanLock?) {
    val v = Verdict.of(stats)
    val kinds = stats.issueKinds
    if (v.waiting) {
        item(key = "waiting") { Notice(v.title, text = "Its problems show here once the app sends its first page load.") }
        return
    }
    if (v.level == Verdict.Level.Ok) {
        item(key = "no-problems") { Notice("No problems " + stats.range.inWords, text = watched(stats)) }
        if (stats.demo) item(key = "simulated") { Simulated() }
        possible(stats)
        return
    }
    item(key = "status") {
        Column(Modifier.panel(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            StatusWord(v, style = Theme.type.title3.weight(FontWeight.Bold))
            Text(v.detail, style = Theme.type.subheadline, color = Theme.ink2)
            if (stats.demo) Simulated(Modifier.padding(top = 2.dp))
        }
    }
    val problemsLock = stats.problemsLock
    if (problemsLock != null && kinds.isEmpty()) {
        // the plan has no problem lists (pages.ts proLock): the totals above, and the plan that has the rest
        item(key = "problems-lock") {
            PlanLine("Every problem, the pages it happens on and how to fix it come with " + (problemsLock.plan ?: "a paid plan") + ".", problemsLock.upgradeURL)
        }
    } else {
        stats.problemsLimit?.let { limit -> item(key = "limit") { LimitPanel(limit) } }
        if (promptsLock != null && kinds.isNotEmpty()) {
            item(key = "prompts-lock") {
                PlanLine("How to fix each one, with a prompt for your coding agent, comes with " + (promptsLock.plan ?: "a paid plan") + ".", promptsLock.upgradeURL)
            }
        }
        if (kinds.isNotEmpty()) {
            // what looks wrong but stops nobody comes last, under its own name
            val (cosmetic, useful) = kinds.partition { it.impact == Impact.Cosmetic }
            if (useful.isNotEmpty()) {
                item(key = "found") { SectionLabel("Problems found", Modifier.padding(top = 6.dp)) }
                items(useful) { k -> KindCard(k, advice = true, fix = promptsLock == null) }
            }
            if (cosmetic.isNotEmpty()) {
                item(key = "cosmetic") {
                    Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
                        SectionLabel("Cosmetic issues", Modifier.weight(1f).alignByBaseline())
                        Text("How pages look", Modifier.alignByBaseline(), style = Theme.type.footnote, color = Theme.ink3)
                    }
                }
                items(cosmetic) { k -> KindCard(k, advice = true, fix = promptsLock == null) }
            }
            stats.withoutPageNote?.let { note ->
                item(key = "without-page") { Text(note, Modifier.fillMaxWidth(), style = Theme.type.footnote, color = Theme.ink3) }
            }
        } else if (stats.problems > 0) {
            // counted in the totals, listed nowhere: say how many and why, never "No problems"
            item(key = "unlisted") { FoundPanel(unlisted(stats)) }
        } else if (stats.errors > 0) {
            // only errors the app reported: GenClass itself found nothing
            item(key = "found-none") { FoundPanel("None " + stats.range.inWords + ".") }
        }
        if (stats.recorded > 0) item(key = "recorded") { RecordedLine(stats) }
        possible(stats)
    }
    if (stats.errors > 0) {
        // errors the app reported itself (its Sentry SDK): a fact, not a problem GenClass found (pages.ts errorCards)
        item(key = "errors") {
            Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SectionLabel("Errors")
                Text(errorsLine(stats), style = Theme.type.subheadline, color = Theme.ink2)
            }
        }
    }
}

/** "GenClass watched 1,204 page loads and found nothing to report.", or that no page loaded in the period. */
private fun watched(stats: AppStats): String =
    if (stats.pageLoads > 0) {
        "GenClass watched ${Format.plural(stats.pageLoads, "page load", "page loads")} and found nothing to report."
    } else {
        "No page loads ${stats.range.inWords}."
    }

/** Problems in the totals with no kind listed: how many, and why the list has none of them. */
private fun unlisted(stats: AppStats): String {
    val why = stats.withoutPageNote
        ?: if (stats.problemsLimit != null) "They are past the plan's list for this month." else "Their kinds are not listed for this period."
    return "${Format.plural(stats.problems, "problem", "problems")} ${stats.range.inWords}. $why"
}

private fun errorsLine(stats: AppStats): String =
    "${Format.plural(stats.errors, "error", "errors")} ${stats.range.inWords}, reported by the app itself. Each one's message and stack trace are on the dashboard."

/** The lower-confidence findings, by kind with their pages (pages.ts possibleCards): never counted as problems. */
private fun LazyListScope.possible(stats: AppStats) {
    val byKind = stats.possibleIssues.groupBy { it.kind }
    val kinds = stats.list("possible_diagnosis").filter { it.key != "expected" && it.count > 0 }.map { k ->
        IssueKind(k.key, Issue.Source.Possible, k.count, byKind[k.key] ?: emptyList())
    }
    if (kinds.isEmpty()) return
    item(key = "possible") {
        Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
            SectionLabel("Possible issues", Modifier.weight(1f).alignByBaseline())
            Text("Lower confidence", Modifier.alignByBaseline(), style = Theme.type.footnote, color = Theme.ink3)
        }
    }
    items(kinds) { k -> KindCard(k, advice = false, fix = false) }
}

/** "Simulated data": the sample app's numbers are not a real site's. */
@Composable
private fun Simulated(modifier: Modifier = Modifier) {
    Text("Simulated data", modifier, style = Theme.type.caption.weight(FontWeight.SemiBold), color = Theme.ink3)
}

/** "Problems found" and one line, when there is no kind to list. */
@Composable
private fun FoundPanel(text: String) {
    Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        SectionLabel("Problems found")
        Text(text, style = Theme.type.subheadline, color = Theme.ink2)
    }
}

// ------------------------------------------------------------------------------------------------------- one kind

/**
 * One kind of problem: its name, how many times, the pages it happened on (the four with the most, as the dashboard
 * lists them), what it means and how it is usually fixed (Kinds: the dashboard's own words).
 * @param advice say what it means (and how it is fixed, when `fix`)
 */
@Composable
private fun KindCard(kind: IssueKind, advice: Boolean, fix: Boolean) {
    val info = Kinds.info(kind)
    val check = kind.source == Issue.Source.Check
    Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(
            Modifier.fillMaxWidth().clearAndSetSemantics {
                contentDescription = info.name + (if (check) ", measured check" else "") + ", " + Format.plural(kind.count, "time", "times")
            },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            // a measured check's key is ink2, as in the Overview's rows and its chart (pages.ts: the checks' slot)
            Box(Modifier.width(3.dp).height(30.dp).background(if (check) Theme.ink2 else Theme.kind(kind.kind)))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text(info.name, style = Theme.type.headline, color = Theme.ink)
                if (check) Text("Measured check", style = Theme.type.caption, color = Theme.ink3)
            }
            Text(
                Format.number(kind.count),
                Modifier.padding(start = 8.dp),
                style = Theme.type.headline.monospacedDigit(),
                color = Theme.ink2,
                maxLines = 1,
            )
        }
        if (kind.pages.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                for (p in kind.pages.take(4)) {
                    Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}) {
                        Text(
                            p.route.ifEmpty { "Page not known" },
                            Modifier.weight(1f).alignByBaseline(),
                            style = Theme.type.caption.monospaced(),
                            color = Theme.ink2,
                            maxLines = 1,
                            overflow = TextOverflow.MiddleEllipsis,
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            Format.number(p.count),
                            Modifier.alignByBaseline(),
                            style = Theme.type.caption.monospacedDigit(),
                            color = Theme.ink3,
                            maxLines = 1,
                        )
                    }
                }
            }
        }
        if (advice && info.what.isNotEmpty()) Part("What it means", info.what)
        if (advice && fix && info.fix.isNotEmpty()) Part("How it is usually fixed", info.fix)
    }
}

/** A labelled part of a kind's card, read by TalkBack as one. */
@Composable
private fun Part(label: String, text: String) {
    Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(label, style = Theme.type.caption.weight(FontWeight.SemiBold), color = Theme.ink3)
        Text(text, style = Theme.type.subheadline, color = Theme.ink)
    }
}

// ------------------------------------------------------------------------------------------------ the month's limit

/**
 * Past the plan's problems a month (dashboard.ts holdProblems, `locked.limit`): the lists stop at a day and the rest are
 * in the totals only. The dashboard's own banner (pages.ts limitLock), so an empty or short list never reads as all.
 */
@Composable
private fun LimitPanel(limit: ProblemsLimit) {
    val open = rememberOpenLink()
    val plan = limit.plan ?: "a paid plan"
    Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Free lists up to ${Format.number(limit.limit)} problems a month", style = Theme.type.subheadline.weight(FontWeight.SemiBold), color = Theme.ink)
        Text(limitMessage(limit, plan), style = Theme.type.subheadline, color = Theme.ink2)
        val url = limit.upgradeURL
        if (url != null) {
            TextLink(
                limit.trialDays?.let { "Start your $it-day free trial" } ?: "Upgrade to $plan",
                style = Theme.type.subheadline.weight(FontWeight.SemiBold),
                color = Theme.green,
            ) { open(url) }
        }
    }
}

/** pages.ts limitLock's message, word for word; the day is the list's last UTC day as that calendar day. */
private fun limitMessage(limit: ProblemsLimit, plan: String): String {
    val since = limit.from?.let { DateWords.monthDay(it) }?.takeIf { it.isNotEmpty() }?.let { " since $it" } ?: ""
    val trial = limit.trialDays?.let { " $it days free, then ${limit.price ?: "the monthly price"}. Cancel any time." } ?: ""
    return "This app found ${Format.number(limit.used)} this month. The ${Format.number(limit.held)} found$since are in the totals, not the lists: their pages and fix prompts come with $plan.$trial"
}
