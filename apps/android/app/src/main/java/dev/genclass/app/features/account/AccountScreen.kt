// The account: who is signed in, the plan and what it covers, the team, and signing out. Paying and changing a plan
// happen on genclass.dev in the browser; this screen only opens that page. The port of
// apps/ios/GenClass/Features/Account/AccountView.swift.
//
// Invariants:
// - The plan shown is the one the account works under, as the genclass command shows it (packages/cli/src/manage.mjs
//   plan): a member of a paying team sees the team's plan, whose team it is, the team's apps and history, never its
//   own Free (AccountDetail.workingTeamPlan); everyone else sees their own plan.
// - Every number is the server's (GET /api/cli/account); nothing is added up here.
// - Helper text on the plan card is ink2 or ink3, never amber (the owner's rule).
// - No confirm step: Sign out signs out (the owner's rule).

package dev.genclass.app.features.account

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CreditCard
import androidx.compose.material.icons.outlined.OpenInBrowser
import androidx.compose.material.icons.outlined.PanTool
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.AccountDetail
import dev.genclass.app.core.ApiClient
import dev.genclass.app.core.Format
import dev.genclass.app.core.TeamPlan
import dev.genclass.app.ui.DateWords
import dev.genclass.app.ui.LocalAppScope
import dev.genclass.app.ui.LocalSession
import dev.genclass.app.ui.LocalStore
import dev.genclass.app.ui.Notice
import dev.genclass.app.ui.OpenRow
import dev.genclass.app.ui.PagePadding
import dev.genclass.app.ui.QuietButton
import dev.genclass.app.ui.RefreshBox
import dev.genclass.app.ui.Screen
import dev.genclass.app.ui.SectionLabel
import dev.genclass.app.ui.StatTile
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.TopBar
import dev.genclass.app.ui.TopBarTitle
import dev.genclass.app.ui.panel
import dev.genclass.app.ui.rememberOpenLink
import dev.genclass.app.ui.weight
import kotlinx.coroutines.launch
import java.net.URI

/** The Account tab's page. */
@Composable
fun AccountScreen() {
    val store = LocalStore.current
    val session = LocalSession.current
    val scope = LocalAppScope.current
    val open = rememberOpenLink()
    // the account's plan, team and limits, each time the page is built (Swift: `.task`)
    LaunchedEffect(store) { store.loadAccount() }
    Screen(topBar = { TopBar(title = { TopBarTitle("Account") }) }) {
        RefreshBox(onRefresh = { store.loadAccount() }) {
            LazyColumn(
                Modifier.fillMaxSize(),
                contentPadding = PagePadding,
                verticalArrangement = Arrangement.spacedBy(Theme.gap),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                val account = session.account
                if (session.isSample) {
                    item {
                        Notice(
                            "You are looking at the sample app",
                            text = "Sign in to see your own app, watch your site live and ask Cluks about it.",
                            action = "Sign in",
                        ) { session.leaveSample() }
                    }
                } else if (account != null) {
                    item {
                        Column(Modifier.panel(padding = 16.dp).semantics(mergeDescendants = true) {}, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text("Signed in as", style = Theme.type.footnote, color = Theme.ink3)
                            Text(
                                account.label,
                                style = Theme.type.title3.weight(FontWeight.SemiBold),
                                color = Theme.ink,
                                maxLines = 1,
                                overflow = TextOverflow.MiddleEllipsis,
                            )
                        }
                    }

                    val d = store.accountDetail
                    val plan = store.overview?.plan
                    val error = store.accountError
                    if (d != null) {
                        item {
                            val team = d.workingTeamPlan
                            if (team != null) {
                                TeamPlanCard(team)
                            } else {
                                OwnPlanCard(d, d.billingURL ?: store.overview?.billingURL, session.siteName)
                            }
                        }
                        if (d.members.isNotEmpty()) {
                            item {
                                Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    SectionLabel("Team")
                                    for (m in d.members) {
                                        Text(m, style = Theme.type.subheadline, color = Theme.ink, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
                                    }
                                }
                            }
                        }
                    } else if (plan != null) {
                        // the overview's plan while the account's details load: the one the account works under
                        item {
                            Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                SectionLabel("Plan")
                                Text(plan.name, style = Theme.type.title3.weight(FontWeight.SemiBold), color = Theme.ink)
                                if (plan.viaTeam) Text("On your team", style = Theme.type.subheadline, color = Theme.ink2)
                                if (error != null) {
                                    Text(
                                        "Its details did not load. " + error.line,
                                        Modifier.padding(top = 4.dp),
                                        style = Theme.type.footnote,
                                        color = Theme.ink3,
                                    )
                                }
                            }
                        }
                    } else if (error != null) {
                        // no Try again for an answer that asking again cannot change (a sign-in from before this route)
                        item {
                            Notice("Could not load your plan", text = error.line, action = if (error.isFinal) null else "Try again") {
                                scope.launch { store.loadAccount() }
                            }
                        }
                    }

                    item {
                        Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                            val home = resolve(session.host, "/account")
                            if (home != null) {
                                OpenRow(
                                    "Open ${session.siteName}",
                                    detail = "Add an app, sign-in methods, sessions",
                                    icon = Icons.Outlined.OpenInBrowser,
                                ) { open(home) }
                                HorizontalDivider(color = Theme.rule)
                            }
                            val privacy = resolve(session.host, "/privacy")
                            if (privacy != null) {
                                OpenRow("Privacy", icon = Icons.Outlined.PanTool) { open(privacy) }
                            }
                        }
                    }

                    item {
                        QuietButton("Sign out", Modifier.padding(top = 6.dp)) { session.signOut() }
                    }
                }
                item {
                    val host = if (session.host == ApiClient.production) "" else " · " + (session.host.host ?: "")
                    Text(
                        ApiClient.clientName + host,
                        Modifier.fillMaxWidth().padding(top = 8.dp),
                        style = Theme.type.caption,
                        color = Theme.ink3,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }
    }
}

/** `path` on the session's host ("/account" on genclass.dev), or null when it cannot be made. */
private fun resolve(host: URI, path: String): URI? = try {
    host.resolve(path)
} catch (e: Exception) {
    null
}

/**
 * The account's own plan, as `genclass plan` shows it: the name and price (or that GenClass set it up), the apps and
 * history it covers, the seats, when it ends or its trial does, and where to manage it.
 */
@Composable
private fun OwnPlanCard(d: AccountDetail, billingURL: URI?, siteName: String) {
    val open = rememberOpenLink()
    // a grant has no price (manage.mjs: "set up by GenClass")
    val comp = d.access == "comp"
    Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        SectionLabel("Plan")
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                d.planName,
                Modifier.weight(1f).alignByBaseline(),
                style = Theme.type.title3.weight(FontWeight.SemiBold),
                color = Theme.ink,
            )
            val right = if (comp) "Set up by GenClass" else d.planPrice
            if (right != null) {
                Text(right, Modifier.alignByBaseline(), style = Theme.type.subheadline, color = Theme.ink2)
            }
        }
        d.planSummary?.let { Text(it, style = Theme.type.subheadline, color = Theme.ink2) }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            StatTile("Apps", appsLine(d), Modifier.weight(1f))
            d.historyDays?.let { StatTile("History", Format.plural(it, "day", "days"), Modifier.weight(1f)) }
            d.seats?.let { StatTile("Seats", "${Format.number(d.seatsUsed)} of ${Format.number(it)}", Modifier.weight(1f)) }
        }
        val end = d.periodEnd
        if (d.cancels && end != null) {
            Text("Ends on " + DateWords.date(end), style = Theme.type.footnote, color = Theme.ink3)
        } else if (d.subscriptionStatus == "trialing" && end != null) {
            Text("Free trial until " + DateWords.date(end), style = Theme.type.footnote, color = Theme.ink3)
        }
        if (billingURL != null) {
            HorizontalDivider(color = Theme.rule)
            OpenRow("Manage plan", detail = "On $siteName, in your browser", icon = Icons.Outlined.CreditCard) { open(billingURL) }
        }
    }
}

/** "2 of 3", or "2, no limit" for a plan without one or a grant (manage.mjs "Apps"). */
private fun appsLine(d: AccountDetail): String {
    val used = Format.number(d.appsUsed)
    val limit = d.appsLimit
    if (limit == null || d.access == "comp") return "$used, no limit"
    return used + " of " + Format.number(limit)
}

/**
 * The plan of the paying team the account has a seat in, as `genclass plan` shows it to a member (manage.mjs): the
 * team's plan, whose team, who pays for the seat, the team's apps and history. The owner manages it, so there is no
 * plan link here.
 */
@Composable
private fun TeamPlanCard(team: TeamPlan) {
    Column(Modifier.panel(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        SectionLabel("Plan")
        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(team.name, style = Theme.type.title3.weight(FontWeight.SemiBold), color = Theme.ink)
            Text(team.teamLine, style = Theme.type.subheadline, color = Theme.ink2, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            StatTile("Team apps", team.appsLine, Modifier.weight(1f))
            team.historyDays?.let { StatTile("History", Format.plural(it, "day", "days"), Modifier.weight(1f)) }
        }
        // manage.mjs "Seat": GenClass's grant for the team, or the owner's payment
        val seat = if (team.source == "comp") "Your seat is set up by GenClass for the team." else "Your seat is paid for by the team's owner."
        Text("$seat Apps you add go into the team's account, under its plan.", style = Theme.type.footnote, color = Theme.ink3)
    }
}
