// The problem rows of an app's dashboard and the sheet one opens: a kind of problem with the pages it happened on most
// (IssueKindRow), one problem on one page (IssueRow), and what a problem is, how often and where, and how it is usually
// fixed (IssueSheet), in the dashboard's own words. Also the lines that say why a list names fewer problems than the
// totals count (UnlistedProblems, LimitLine). The port of those views in
// apps/ios/GenClass/Features/AppDetail/AppDashboard.swift.
//
// Invariants:
// - Every number is the server's (IssueKind.count is the kind's whole count in the period, Issue.count a page's).
// - "No problems" is never said from an empty list: problems the lists do not name (no page, the plan's limit, a plan
//   with the totals only) are said in words.
// - How a problem is fixed is shown only when the app's plan has it (`AppStats.promptsLock` absent), as on the dashboard
//   (pages.ts FIXLOCK); otherwise the sheet names the plan that has it.
// - TalkBack reads a row as one button with the iPhone's VoiceOver label ("Stale data, on /cart, 12 times").
// - Helper text is ink2 or ink3, never amber; a measured check's bar is ink2, a kind's is its chart colour.

package dev.genclass.app.features.appdetail

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.outlined.OpenInBrowser
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.AppStats
import dev.genclass.app.core.Format
import dev.genclass.app.core.Issue
import dev.genclass.app.core.IssueKind
import dev.genclass.app.core.Kinds
import dev.genclass.app.core.ProblemsLimit
import dev.genclass.app.ui.DateWords
import dev.genclass.app.ui.OpenRow
import dev.genclass.app.ui.PlanLine
import dev.genclass.app.ui.SectionLabel
import dev.genclass.app.ui.TextLink
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.kind
import dev.genclass.app.ui.monospaced
import dev.genclass.app.ui.monospacedDigit
import dev.genclass.app.ui.panel
import dev.genclass.app.ui.rememberOpenLink
import dev.genclass.app.ui.weight

/**
 * A problem the person opened: one kind with its pages (IssueKind), or one problem on one page (Issue, a possible one).
 * `key` names it in the saved state, so the sheet opens again on the same problem after the activity is recreated.
 */
internal class PickedProblem private constructor(val issue: Issue, val pages: List<Issue>?, val key: String) {
    companion object {
        fun of(kind: IssueKind) = PickedProblem(kind.issue, kind.pages, "kind|" + kind.id)

        fun of(issue: Issue) = PickedProblem(issue, null, "issue|" + issue.id)

        /** The problem `key` names in `stats`, or null when the numbers no longer have it. */
        fun find(stats: AppStats, key: String): PickedProblem? = when {
            key.startsWith("kind|") -> stats.issueKinds.firstOrNull { "kind|" + it.id == key }?.let { of(it) }
            key.startsWith("issue|") -> stats.possibleIssues.firstOrNull { "issue|" + it.id == key }?.let { of(it) }
            else -> null
        }
    }
}

/** One problem on one page (Issue): its kind, its page, how many times. The whole row opens it. */
@Composable
internal fun IssueRow(issue: Issue, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val c = Theme.colors
    val name = Kinds.info(issue).name
    val label = name + ", " + (if (issue.route.isEmpty()) "on several pages" else issue.route) + ", " + Format.plural(issue.count, "time", "times")
    Row(
        modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .clearAndSetSemantics { contentDescription = label }
            .padding(vertical = 7.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.width(3.dp).height(34.dp).background(if (issue.source == Issue.Source.Check) c.ink2 else c.kind(issue.kind)))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(name, style = Theme.type.subheadline.weight(FontWeight.Medium), color = c.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                if (issue.route.isEmpty()) "On several pages" else issue.route,
                style = Theme.type.caption.monospaced(),
                color = c.ink3,
                maxLines = 1,
                overflow = TextOverflow.MiddleEllipsis,
            )
        }
        Text(Format.number(issue.count), style = Theme.type.subheadline.weight(FontWeight.SemiBold).monospacedDigit(), color = c.ink2)
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = c.ink3, modifier = Modifier.size(18.dp))
    }
}

/**
 * One kind of problem (IssueKind): its name ("Measured check" beside a check's), the first two pages it happened on,
 * as the dashboard's "Needs attention" names them (pages.ts advisor), and how many times in the period. The whole row
 * opens it.
 */
@Composable
internal fun IssueKindRow(kind: IssueKind, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val c = Theme.colors
    val name = Kinds.info(kind).name
    val check = kind.source == Issue.Source.Check
    val pages = kind.pages.map { it.route }.filter { it.isNotEmpty() }.take(2).joinToString(", ")
    val label = name + (if (check) ", measured check" else "") + (if (pages.isEmpty()) "" else ", on $pages") + ", " +
        Format.plural(kind.count, "time", "times")
    Row(
        modifier
            .fillMaxWidth()
            .clickable(role = Role.Button, onClick = onClick)
            .clearAndSetSemantics { contentDescription = label }
            .padding(vertical = 7.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.width(3.dp).height(34.dp).background(if (check) c.ink2 else c.kind(kind.kind)))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    name,
                    Modifier.weight(1f, fill = false).alignByBaseline(),
                    style = Theme.type.subheadline.weight(FontWeight.Medium),
                    color = c.ink,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (check) {
                    Text(
                        "Measured check",
                        Modifier.alignByBaseline(),
                        style = Theme.type.caption2.weight(FontWeight.SemiBold),
                        color = c.ink3,
                        maxLines = 1,
                    )
                }
            }
            if (pages.isNotEmpty()) {
                Text(pages, style = Theme.type.caption.monospaced(), color = c.ink3, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            }
        }
        Text(Format.number(kind.count), style = Theme.type.subheadline.weight(FontWeight.SemiBold).monospacedDigit(), color = c.ink2)
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, contentDescription = null, tint = c.ink3, modifier = Modifier.size(18.dp))
    }
}

/**
 * One problem: what it is, how often and where, and how it is usually fixed (the dashboard's own words). How it is fixed
 * is left out when the app's plan leaves it out (`locked.prompts`), as on the dashboard. `pages`: the pages a kind
 * happened on, the most first (IssueKind.pages); null for one problem on one page (an Issue row). The content of the
 * dashboard's bottom sheet; it scrolls itself.
 */
@Composable
internal fun IssueSheet(issue: Issue, stats: AppStats?, pages: List<Issue>? = null) {
    val c = Theme.colors
    val open = rememberOpenLink()
    val info = Kinds.info(issue)
    val several = pages == null && issue.route.isEmpty()
    Column(
        Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(start = Theme.side, end = Theme.side, top = 8.dp, bottom = Theme.side),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                when (issue.source) {
                    Issue.Source.Check -> "Measured check"
                    Issue.Source.Possible -> "Possible problem"
                    Issue.Source.Found -> "Found by GenClass"
                },
                style = Theme.type.footnote.weight(FontWeight.SemiBold),
                color = c.ink3,
            )
            Text(info.name, Modifier.semantics { heading() }, style = Theme.type.title2.weight(FontWeight.Bold), color = c.ink)
            Text(
                (listOf(Format.plural(issue.count, "time", "times")) + listOfNotNull(stats?.range?.inWords)).joinToString(" ") +
                    (if (several) ", on several pages" else ""),
                style = Theme.type.subheadline,
                color = c.ink2,
            )
            if (issue.route.isNotEmpty()) {
                SelectionContainer {
                    Text(issue.route, style = Theme.type.subheadline.monospaced(), color = c.ink)
                }
            }
        }
        if (pages != null && pages.size > 1) {
            Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SectionLabel("Where it happened")
                for (p in pages.take(10)) {
                    Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}) {
                        Text(
                            p.route.ifEmpty { "No page" },
                            Modifier.weight(1f).alignByBaseline(),
                            style = Theme.type.subheadline.monospaced(),
                            color = c.ink,
                            maxLines = 1,
                            overflow = TextOverflow.MiddleEllipsis,
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            Format.number(p.count),
                            Modifier.alignByBaseline(),
                            style = Theme.type.subheadline.monospacedDigit(),
                            color = c.ink2,
                        )
                    }
                }
                if (pages.size > 10) {
                    Text(
                        "And " + Format.plural(pages.size - 10, "more page", "more pages") + " on the dashboard",
                        style = Theme.type.footnote,
                        color = c.ink3,
                    )
                }
            }
        }
        if (info.what.isNotEmpty()) {
            Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                SectionLabel("What it means")
                Text(info.what, style = Theme.type.body, color = c.ink)
            }
        }
        val lock = stats?.promptsLock
        if (lock != null) {
            // the plan has no fixes: the dashboard shows no "Fix:" line and no prompt (pages.ts FIXLOCK)
            PlanLine("How to fix it, with a prompt for your coding agent, comes with " + (lock.plan ?: "a paid plan") + ".", lock.upgradeURL)
        } else {
            if (info.fix.isNotEmpty()) {
                Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    SectionLabel("How it is usually fixed")
                    Text(info.fix, style = Theme.type.body, color = c.ink)
                }
            }
            val url = stats?.dashboardURL
            if (url != null) {
                OpenRow(
                    "Get the fix prompt",
                    Modifier.panel(),
                    detail = "The dashboard has a prompt for your coding agent",
                    icon = Icons.Outlined.OpenInBrowser,
                ) { open(url) }
            }
        }
    }
}

/**
 * Problems in the totals that no list names, in words (never "no problems"): the plan shows the totals only, the
 * plan's problems a month were passed (pages.ts limitLock), or they came without a page.
 */
@Composable
internal fun UnlistedProblems(stats: AppStats) {
    val lock = stats.problemsLock
    val limit = stats.problemsLimit
    when {
        lock != null -> PlanLine("The list of problems comes with " + (lock.plan ?: "a plan") + ".", lock.upgradeURL)
        limit != null -> LimitLine(limit)
        else -> Text(
            stats.withoutPageNote ?: (Format.plural(stats.problems, "problem", "problems") + " " + stats.range.inWords + ". This period's list does not name them."),
            Modifier.panel(),
            style = Theme.type.subheadline,
            color = Theme.ink2,
        )
    }
}

/**
 * Past the plan's problems a month (Free: 5,000): the lists stop at a day and the problems found since are in the
 * totals only. The dashboard's banner in its words (pages.ts limitLock), with the way to the plan that lists them.
 */
@Composable
internal fun LimitLine(limit: ProblemsLimit) {
    val open = rememberOpenLink()
    val plan = limit.plan ?: "a paid plan"
    val day = limit.from?.let { DateWords.monthDay(it) }.orEmpty()
    val since = if (day.isEmpty()) "" else " since $day"
    val trial = limit.trialDays?.let { " $it days free, then " + (limit.price ?: "the monthly price") + ". Cancel any time." } ?: ""
    Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            "Free lists up to " + Format.number(limit.limit) + " problems a month",
            style = Theme.type.subheadline.weight(FontWeight.SemiBold),
            color = Theme.ink,
        )
        Text(
            "This app found " + Format.number(limit.used) + " this month. The " + Format.number(limit.held) + " found" + since +
                " are in the totals, not the lists: their pages and fix prompts come with " + plan + "." + trial,
            style = Theme.type.subheadline,
            color = Theme.ink2,
        )
        val url = limit.upgradeURL
        if (url != null) TextLink("See plans") { open(url) }
    }
}
