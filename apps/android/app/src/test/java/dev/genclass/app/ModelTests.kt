// The app reads genclass.dev's answers the way the dashboard and the genclass command do. The port of
// apps/ios/GenClassTests/ModelTests.swift: the same tests, cases and numbers. The fixtures are real answers:
// src/test/resources/sample-*.json is GET https://genclass.dev/api/projects/sample (the public sample dashboard,
// simulated data; the same files as the iPhone app's). The other tests build their answers inline, in the server's own
// shapes (telemetry-worker/src/cli.ts, dashboard.ts, auth.ts lockedJson). The Store's choices (the most used app, the
// current app, a live count's age) are tested through its pure functions, so no test touches the Keystore or the disk
// copy. kinds.json is read from src/main/assets (the test task runs in the module's folder). AnswerTextTests is the port
// of AnswerTextTests.swift.

package dev.genclass.app

import dev.genclass.app.core.AccountDetail
import dev.genclass.app.core.AgentWork
import dev.genclass.app.core.AnswerBlocks
import dev.genclass.app.core.ApiAnswer
import dev.genclass.app.core.ApiClient
import dev.genclass.app.core.ApiError
import dev.genclass.app.core.AppStats
import dev.genclass.app.core.AppUsage
import dev.genclass.app.core.Dates
import dev.genclass.app.core.Format
import dev.genclass.app.core.Heat
import dev.genclass.app.core.Issue
import dev.genclass.app.core.Json
import dev.genclass.app.core.Kinds
import dev.genclass.app.core.Overview
import dev.genclass.app.core.Place
import dev.genclass.app.core.Project
import dev.genclass.app.core.StatsKey
import dev.genclass.app.core.StatsRange
import dev.genclass.app.core.Store
import dev.genclass.app.core.TeamPlan
import dev.genclass.app.core.Verdict
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.File
import java.io.IOException
import java.net.URI
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import java.util.concurrent.CancellationException

private val api = ApiClient(URI("https://genclass.dev"), null)

private fun fixture(name: String): Json {
    val text = checkNotNull(ModelTestsFiles::class.java.getResource("/$name.json")) { "no fixture $name" }.readText()
    val json = Json.parse(text)
    assertFalse(json.isNull)
    return json
}

/** Reads kinds.json once for the tests that name a kind. */
private object ModelTestsFiles {
    init {
        Kinds.load(File("src/main/assets/kinds.json").readText())
    }

    fun loadKinds() = Unit
}

private fun day(i: Instant, zone: ZoneId = ZoneId.systemDefault()) = i.atZone(zone)

class StatsTests {
    @Before fun kinds() = ModelTestsFiles.loadKinds()

    @Test fun readsTheSampleDashboard() {
        val s = AppStats(fixture("sample-7d"), api)
        assertEquals("Sample storefront (simulated data)", s.name)
        assertEquals(StatsRange.Week, s.range)
        assertTrue(s.demo)
        assertEquals(1793, s.pageLoads)
        assertEquals(37, s.found)
        assertEquals(10, s.fixedLive)
        assertEquals(26, s.checks)
        assertEquals(938, s.visits)
        assertEquals(2438, s.pageViews)
        assertEquals(43, s.before("detections"))
        assertEquals(7, s.series.size)
        assertNotNull(s.series.first().date)
        assertEquals(2, s.series.first().kinds["duplicate"])
        assertEquals(listOf(488, 178, 84), s.funnels.first().counts)
        assertEquals(3, s.agent.found)
        assertNotNull(s.lastEvent)
    }

    @Test fun splitsAProblemIntoItsKindAndItsPage() {
        val s = AppStats(fixture("sample-7d"), api)
        val top = s.issues.first()
        // the most frequent first: stale responses on /search, 9 times
        assertEquals("stale", top.kind)
        assertEquals("/search", top.route)
        assertEquals(9, top.count)
        assertEquals(Issue.Source.Found, top.source)
        assertTrue(s.issues.any { it.source == Issue.Source.Check && it.kind == "scroll-lock-stuck" && it.route == "/products/:id" })
        assertEquals("Stale responses", Kinds.info(top).name)
    }

    @Test fun readsHourBuckets() {
        val s = AppStats(fixture("sample-24h"), api)
        assertEquals(StatsRange.Day, s.range)
        assertEquals(24, s.series.size)
        assertTrue(s.series.all { it.date != null })
    }

    @Test fun neverKeepsTheAppKeyInTheDiskCopy() {
        val s = AppStats(fixture("sample-7d"), api)
        assertTrue(s.source["token"].isNull)
        assertEquals(s.name, s.source["name"].string)
    }

    @Test fun aMissingFieldIsEmptyNotAnError() {
        val s = AppStats(Json.Obj(emptyMap()), api)
        assertEquals(0, s.pageLoads)
        assertTrue(s.issues.isEmpty())
        assertTrue(s.issueKinds.isEmpty())
        assertNull(s.withoutPageNote)
        assertNull(s.problemsLimit)
        // nothing sent at all: waiting, never Healthy
        assertEquals("Waiting for the first page load", Verdict(s).title)
        val o = Overview(Json.parse("not json"), api)
        assertTrue(o.projects.isEmpty())
        assertNull(AccountDetail(Json.Null, api).workingTeamPlan)
    }

    /** A number too big for an Int, or negative, is a count the app can still add up and show: never a crash. */
    @Test fun aHugeNumberIsCappedNotACrash() {
        val s = AppStats(
            Json.obj(
                "totals" to Json.obj("sessions" to 1e300, "detections" to 1e19, "checks" to -5),
                "previous" to Json.obj("detections" to 1e300),
                "series" to listOf(Json.obj("bucket" to "2026-12-03", "sessions" to 1e300)),
            ),
            api,
        )
        assertEquals(Json.MOST, s.pageLoads)
        assertEquals(Json.MOST, s.found)
        assertEquals(0, s.checks)
        assertEquals(Json.MOST, s.problems)
        assertEquals(Json.MOST, s.before("detections"))
        assertEquals(Json.MOST, s.series.first().pageLoads)
        assertEquals(Json.MOST, Json.Num(1e300).count)
        assertEquals(3, Json.Num(2.6).count)
        assertEquals(0, Json.Num(-1.0).count)
        Verdict(s)
        assertEquals(Json.MOST, TeamPlan.from(Json.obj("id" to "startup", "used_apps" to 1e300))?.usedApps)
    }

    /** A day bucket charts on its own calendar day on the phone: "2026-11-29" is Nov 29 in any time zone (pages.ts label). */
    @Test fun dayBucketsAreTheirOwnCalendarDay() {
        val s = AppStats(fixture("sample-7d"), api)
        val first = checkNotNull(s.series.first().date)
        assertEquals("2026-11-29", s.series.first().bucket)
        val here = day(first)
        assertEquals(listOf(11, 29, 0), listOf(here.monthValue, here.dayOfMonth, here.hour))
        for (zone in listOf("America/Toronto", "America/Los_Angeles", "Asia/Tokyo", "UTC")) {
            val z = ZoneId.of(zone)
            val d = day(checkNotNull(Dates.parse("2026-12-03", z)), z)
            assertEquals(listOf(2026, 12, 3, 0, 0), listOf(d.year, d.monthValue, d.dayOfMonth, d.hour, d.minute))
        }
        // an hour bucket stays the UTC hour it names, shown in the phone's own time
        val toronto = ZoneId.of("America/Toronto")
        assertEquals(Dates.parse("2026-12-05T02:00:00Z"), Dates.parse("2026-12-05T02", toronto))
        assertNull(Dates.day("2026-02-31"))
        assertNull(Dates.day("2026-1-03"))
        assertNull(Dates.day("not a day"))
    }
}

class ProblemKindTests {
    @Before fun kinds() = ModelTestsFiles.loadKinds()

    private val seen = "2026-12-01T10:00:00Z"

    private fun breakdown(vararg pairs: Pair<String, Int>): List<Json> = pairs.map { Json.obj("key" to it.first, "count" to it.second) }

    /** "To fix" is per kind, what stops visitors first: the order packages/cli/src/kinds.mjs problemList gives this sample. */
    @Test fun toFixIsPerKindLikeTheDashboard() {
        val s = AppStats(fixture("sample-7d"), api)
        val kinds = s.issueKinds
        assertEquals(listOf("scroll-lock-stuck", "duplicate", "failing", "conflict", "stale", "click-blocked", "text-invisible", "slow", "image-broken"), kinds.map { it.kind })
        assertEquals(listOf(12, 9, 8, 3, 12, 2, 7, 5, 5), kinds.map { it.count })
        assertEquals(Issue.Source.Check, kinds[0].source)
        val dup = kinds[1]
        assertEquals(listOf("/checkout", "/cart", "/products/:id"), dup.pages.map { it.route })
        assertEquals(listOf(5, 3, 1), dup.pages.map { it.count })
        assertEquals(9, dup.issue.count)
        assertEquals("", dup.issue.route)
        assertEquals("Stale responses", Kinds.info(kinds[4]).name)
        assertEquals(63, s.problems)
        assertNull(s.withoutPageNote)
        // the per-page rows stay for the Problems part
        assertEquals("/search", s.issues.first().route)
    }

    @Test fun aKindSpreadOverManyPagesRanksByItsTotal() {
        val perPage = (0 until 20).map { Json.obj("key" to "inconsistent\t/p$it", "count" to 2) } + Json.obj("key" to "stale\t/search", "count" to 30)
        val s = AppStats(
            Json.obj(
                "lastEvent" to seen,
                "totals" to Json.obj("detections" to 80, "detectionsWithPage" to 70),
                "breakdowns" to Json.obj(
                    "detect_diagnosis" to breakdown("stale" to 30, "inconsistent" to 40, "expected" to 99, "failing" to 10),
                    "detect_issue" to perPage,
                ),
                // a kind with no page in the per-page list takes its pages from the latest detections (pages.ts whereOf)
                "recent" to listOf(
                    Json.obj("kind" to "detect", "diagnosis" to "failing", "route" to "/cart"),
                    Json.obj("kind" to "detect", "diagnosis" to "failing", "route" to "/cart"),
                    Json.obj("kind" to "possible", "diagnosis" to "failing", "route" to "/"),
                ),
            ),
            api,
        )
        assertEquals(listOf("failing", "inconsistent", "stale"), s.issueKinds.map { it.kind })
        assertEquals(20, s.issueKinds[1].pages.size)
        assertEquals(listOf("/cart"), s.issueKinds[0].pages.map { it.route })
        assertEquals(2, s.issueKinds[0].pages.first().count)
        assertEquals("stale", s.issues.first().kind)
        assertEquals(10, s.foundWithoutPage)
        assertEquals("10 problems arrived without a page.", s.withoutPageNote)
    }

    @Test fun theProblemsLimitIsReadAsSent() {
        val s = AppStats(
            Json.obj(
                "locked" to Json.obj(
                    "limit" to Json.obj(
                        "limit" to 5000, "used" to 5210, "held" to 210, "from" to "2026-12-03",
                        "plan" to "Solo Dev", "upgrade_url" to "https://genclass.dev/account/billing", "trial_days" to 7,
                    ),
                ),
            ),
            api,
        )
        val l = s.problemsLimit
        assertEquals(210, l?.held)
        assertEquals("Solo Dev", l?.plan)
        assertEquals(7, l?.trialDays)
        assertNotNull(l?.upgradeURL)
        assertEquals(3, l?.from?.let { day(it).dayOfMonth })
    }

    /** A plan without fixes (`locked.prompts`, cli.ts lockPrompts) is read, so no screen shows a fix the dashboard hides. */
    @Test fun aPlanWithoutFixesIsRead() {
        val locked = AppStats(
            Json.obj("locked" to Json.obj("prompts" to Json.obj("plan" to "Solo Dev", "upgrade_url" to "https://genclass.dev/account/billing"))),
            api,
        )
        assertEquals("Solo Dev", locked.promptsLock?.plan)
        assertNotNull(locked.promptsLock?.upgradeURL)
        assertNull(AppStats(Json.Obj(emptyMap()), api).promptsLock)
    }

    /** "Fixed live" and its line are the dashboard's tile: the undone share in guard or heal mode, else Observe mode. */
    @Test fun theLineUnderFixedLiveIsTheDashboards() {
        val sample = AppStats(fixture("sample-7d"), api)
        assertNull(sample.fixedLiveNote)
        assertEquals(10, sample.fixedLiveTotal)
        assertEquals(14, sample.checkFixesApplied)
        assertEquals(listOf("check_fix", "coalesce", "discard"), sample.didOnPage.map { it.key })
        assertEquals(14, sample.didOnPage.first().count)
        assertEquals("Fixed a measured check", Kinds.action("check_fix"))

        val guarding = AppStats(
            Json.obj(
                "lastEvent" to seen,
                "totals" to Json.obj("detections" to 8, "interventions" to 12, "checks" to 3),
                "breakdowns" to Json.obj(
                    "mode" to breakdown("guard" to 90, "observe" to 10),
                    "action_outcome" to breakdown("applied" to 12, "undone" to 3),
                    "check_fix" to breakdown("applied" to 2, "undone" to 0),
                ),
            ),
            api,
        )
        assertTrue(guarding.acting)
        assertEquals("25% undone", guarding.fixedLiveNote)
        assertEquals(14, guarding.fixedLiveTotal)
        val observing = AppStats(
            Json.obj(
                "lastEvent" to seen,
                "totals" to Json.obj("detections" to 37),
                "breakdowns" to Json.obj("mode" to breakdown("observe" to 100)),
            ),
            api,
        )
        assertFalse(observing.acting)
        assertEquals("Observe mode", observing.fixedLiveNote)
        // more undone than applied (the server's numbers disagree) is written as it is, never cut to an Int's range
        val odd = AppStats(
            Json.obj(
                "lastEvent" to seen,
                "totals" to Json.obj("interventions" to 1),
                "breakdowns" to Json.obj(
                    "mode" to breakdown("guard" to 100),
                    "action_outcome" to listOf(Json.obj("key" to "applied", "count" to 1), Json.obj("key" to "undone", "count" to 1e300)),
                ),
            ),
            api,
        )
        assertEquals("100000000000% undone", odd.fixedLiveNote)
    }

    /** Agent work is "any" when one count is above zero; five counts at the cap never add up below zero. */
    @Test fun agentWorkAtTheCapIsStillSome() {
        assertFalse(AgentWork().any)
        assertTrue(AgentWork(open = 1).any)
        assertTrue(AgentWork(Json.MOST, Json.MOST, Json.MOST, Json.MOST, Json.MOST).any)
        assertTrue(AgentWork(Int.MAX_VALUE, Int.MAX_VALUE, Int.MAX_VALUE, Int.MAX_VALUE, Int.MAX_VALUE).any)
    }

    /** The Speed part's answer says how many visits it could not read yet, so a screen can ask again (heat-ui.ts readMore). */
    @Test fun theSpeedAnswerSaysWhatItHasNotReadYet() {
        val h = Heat(Json.obj("days" to 7, "visits" to Json.obj("total" to 40, "read" to 30, "pending" to 10, "behind" to 2)), api)
        assertEquals(10, h.pending)
        assertEquals(2, h.behind)
        val done = Heat(Json.obj("days" to 7, "visits" to Json.obj("total" to 40, "read" to 40)), api)
        assertEquals(0, done.pending)
        assertEquals(0, done.behind)
    }

    /** Pages per visit and one-page visits come from the visits table, as on the dashboard. */
    @Test fun visitsAreTheDashboards() {
        val s = AppStats(fixture("sample-7d"), api)
        assertEquals(938, s.visits)
        assertEquals(938, s.visitSessions)
        assertEquals("2.6", s.pagesPerVisit)
        assertEquals("41%", s.onePageVisits)
        assertFalse(s.visitsNeedNewestRuntime)
        // page views without visits: an older runtime, not zero visits
        val older = AppStats(Json.obj("lastEvent" to seen, "totals" to Json.obj("ix_views" to 500, "ix_sessions" to 0)), api)
        assertTrue(older.visitsNeedNewestRuntime)
        assertNull(older.pagesPerVisit)
        assertNull(older.onePageVisits)
        val even = AppStats(Json.obj("visits" to Json.obj("sessions" to 10, "pages" to 30, "bounces" to 0)), api)
        assertEquals("3", even.pagesPerVisit)
    }
}

class VerdictTests {
    /** `kind`: which measured check the `checks` are */
    private fun stats(loads: Int, found: Int = 0, fixed: Int = 0, checks: Int = 0, kind: String = "image-broken", errors: Int = 0, rage: Int = 0, vararg more: Pair<String, Any>): AppStats = AppStats(
        Json.obj(
            "range" to "7d", "lastEvent" to "2026-12-01T10:00:00Z",
            "totals" to Json.obj("sessions" to loads, "detections" to found, "interventions" to fixed, "checks" to checks, "errors" to errors, "ix_rage" to rage),
            "breakdowns" to Json.obj("check_kind" to if (checks > 0) listOf(Json.obj("key" to kind, "count" to checks)) else emptyList<Json>()),
            *more,
        ),
        api,
    )

    /** An app that never sent anything is waiting for its first page load: no status word, no colour, never Healthy. */
    @Test fun anAppThatSentNothingIsWaiting() {
        val none = AppStats(Json.obj("range" to "24h", "totals" to Json.obj("sessions" to 0)), api)
        assertTrue(none.waiting)
        val v = Verdict(none)
        assertTrue(v.waiting)
        assertEquals("Waiting for the first page load", v.title)
        assertNotEquals(Verdict.Level.Ok, v.level)
        assertFalse(v.title in listOf("Healthy", "Minor issues", "Needs attention", "Serious", "Critical"))
        // once it has sent something, a quiet period is Healthy
        val quiet = stats(loads = 0)
        assertFalse(quiet.waiting)
        assertEquals("Healthy", Verdict(quiet).title)
        assertFalse(Verdict(quiet).waiting)
    }

    /** The dashboard's degrees (telemetry-worker/src/pages.ts verdict). */
    @Test fun degrees() {
        assertEquals("Healthy", Verdict(stats(loads = 1000)).title)
        assertEquals("Minor issues", Verdict(stats(loads = 1000, found = 4)).title) // under 1 in 200
        assertEquals("Needs attention", Verdict(stats(loads = 1000, found = 5)).title) // 1 in 200
        assertEquals("Serious", Verdict(stats(loads = 1000, found = 20)).title) // 1 in 50
        assertEquals("Critical", Verdict(stats(loads = 1000, found = 100)).title) // 1 in 10
        assertEquals("All fixed live, not yet in the code", Verdict(stats(loads = 1000, found = 8, fixed = 8)).detail)
        assertEquals("Minor issues", Verdict(stats(loads = 1000, checks = 99)).title)
        assertEquals("Needs attention", Verdict(stats(loads = 1000, checks = 100)).title)
        assertEquals("Needs attention", Verdict(stats(loads = 1000, errors = 1)).title)
        // without page loads to compare, the count alone
        assertEquals("Minor issues", Verdict(stats(loads = 0, found = 9)).title)
        assertEquals("Needs attention", Verdict(stats(loads = 0, found = 10)).title)
        assertEquals("Serious", Verdict(stats(loads = 0, found = 100)).title)
        assertEquals("Critical", Verdict(stats(loads = 0, found = 1000)).title)
    }

    /** Numbers at the cap still give a status and a share as written, never a wrapped count or a cut percent. */
    @Test fun numbersAtTheCap() {
        val was = Locale.getDefault()
        Locale.setDefault(Locale.US)
        try {
            val v = Verdict(stats(loads = 1, found = Json.MOST, checks = Json.MOST))
            assertEquals("Critical", v.title)
            // more problems than page loads is no share of them
            assertEquals("1,000,000,000 problems not fixed live", v.detail)
            // a half rounds away from zero, as Swift's .rounded(): 1 in 8 is 13%, as on the iPhone
            assertEquals("1 problem not fixed live, on 13% of page loads", Verdict(stats(loads = 8, found = 1)).detail)
        } finally {
            Locale.setDefault(was)
        }
    }

    /** How a page looks never makes an app need attention, however often it is seen. */
    @Test fun cosmeticIssuesStayMinor() {
        val v = Verdict(stats(loads = 1000, checks = 900, kind = "layout-shift"))
        assertEquals("Minor issues", v.title)
        assertEquals("900 cosmetic issues, on 90% of page loads", v.detail)
        assertEquals("Minor issues", Verdict(stats(loads = 0, checks = 5000, kind = "ad-heavy")).title)
        // a check the app does not know (a newer runtime) is not called cosmetic
        assertEquals("Needs attention", Verdict(stats(loads = 1000, checks = 100, kind = "something-new")).title)
    }

    /** Problems only the recordings show, rage clicks and a site that went quiet are never "Healthy". */
    @Test fun whatTheTotalsDoNotCount() {
        val seen = Verdict(stats(loads = 1000, more = arrayOf("recorded" to 3)))
        assertEquals("Minor issues", seen.title)
        assertEquals("3 problems in recordings", seen.detail)
        assertEquals("5 rage clicks in the last 7 days", Verdict(stats(loads = 1000, rage = 5)).detail)
        assertEquals("Healthy", Verdict(stats(loads = 1000, rage = 4)).title)
        assertEquals("Healthy", Verdict(stats(loads = 1000, rage = 9, more = arrayOf("recorded_rage" to true))).title)
        assertEquals("Nothing arrived", Verdict(stats(loads = 0, more = arrayOf("silent" to true))).title)
        // a share is only said when it is one
        assertEquals("7 problems not fixed live", Verdict(stats(loads = 2, found = 7)).detail)
    }

    @Test fun theSampleNeedsAttention() {
        val v = Verdict(AppStats(fixture("sample-7d"), api))
        assertEquals("Needs attention", v.title)
        assertEquals("27 problems not fixed live, on 2% of page loads", v.detail)
    }
}

class DefaultAppTests {
    private val noon = Instant.ofEpochSecond(1_800_000_000)

    /** The default app is the most used one: the most page loads. */
    @Test fun theMostUsedAppIsTheDefault() {
        assertEquals("store", Store.mostUsed(listOf(AppUsage("docs", 18, null), AppUsage("store", 64, null), AppUsage("blog", 3, null))))
        assertEquals("only", Store.mostUsed(listOf(AppUsage("only", 0, null))))
        assertNull(Store.mostUsed(emptyList()))
    }

    @Test fun aTieGoesToTheLatestPageLoadThenTheEarlierInTheList() {
        assertEquals("b", Store.mostUsed(listOf(AppUsage("a", 5, noon), AppUsage("b", 5, noon.plusSeconds(60)))))
        assertEquals("b", Store.mostUsed(listOf(AppUsage("a", 0, null), AppUsage("b", 0, noon))))
        assertEquals("a", Store.mostUsed(listOf(AppUsage("a", 5, noon), AppUsage("b", 5, noon))))
        assertEquals("a", Store.mostUsed(listOf(AppUsage("a", 0, null), AppUsage("b", 0, null))))
    }

    /** Decided for the refresh's own period, only while it is the one shown and once every app's numbers answered. */
    @Test fun theMostUsedAppIsDecidedForItsOwnPeriod() {
        val a = Project("a", "A")
        val b = Project("b", "B")
        val c = Project("c", "C")
        fun loads(n: Int, r: StatsRange) = AppStats(Json.obj("range" to r.raw, "lastEvent" to "2026-12-01T10:00:00Z", "totals" to Json.obj("sessions" to n)), api)
        val stats = mutableMapOf(
            StatsKey("a", StatsRange.Day) to loads(50, StatsRange.Day),
            StatsKey("b", StatsRange.Day) to loads(10, StatsRange.Day),
            StatsKey("b", StatsRange.Week) to loads(400, StatsRange.Week),
        )
        assertEquals("a", Store.mostUsed(StatsRange.Day, StatsRange.Day, listOf(a, b), stats, emptySet()))
        // the period changed while that refresh ran: no decision from a period no longer shown
        assertNull(Store.mostUsed(StatsRange.Day, StatsRange.Week, listOf(a, b), stats, emptySet()))
        // the week's numbers are only partly in: wait for them
        assertNull(Store.mostUsed(StatsRange.Week, StatsRange.Week, listOf(a, b), stats, emptySet()))
        stats[StatsKey("a", StatsRange.Week)] = loads(100, StatsRange.Week)
        assertEquals("b", Store.mostUsed(StatsRange.Week, StatsRange.Week, listOf(a, b), stats, emptySet()))
        // an app whose numbers cannot come (its plan's lock) counts as none; one that failed for a moment waits
        assertEquals("b", Store.mostUsed(StatsRange.Week, StatsRange.Week, listOf(a, b, c), stats, setOf("c")))
        assertNull(Store.mostUsed(StatsRange.Week, StatsRange.Week, listOf(a, b, c), stats, emptySet()))
        assertNull(Store.mostUsed(StatsRange.Week, StatsRange.Week, listOf(c), stats, setOf("c")))
    }

    /** Once decided, the most used app stays through a new period or a pull; it is decided again only when it leaves. */
    @Test fun theMostUsedAppIsDecidedOnce() {
        val apps = listOf(Project("a", "A"), Project("b", "B"))
        assertTrue(Store.decidesMain(null, false, apps))
        assertTrue(Store.decidesMain("a", false, apps))
        assertFalse(Store.decidesMain("a", true, apps))
        // the app decided left the account (deleted, moved): decided again
        assertTrue(Store.decidesMain("gone", true, apps))
        assertTrue(Store.decidesMain(null, true, apps))
    }

    /** The current app is the one picked; when the pick leaves the account, the most used one; then the first. */
    @Test fun theCurrentAppFallsBackToTheMostUsedWhenThePickIsGone() {
        val apps = listOf(Project("a", "A"), Project("b", "B"), Project("c", "C"))
        assertEquals("c", Store.currentApp("c", "b", apps)?.id)
        assertEquals("b", Store.currentApp("gone", "b", apps)?.id)
        assertEquals("b", Store.currentApp(null, "b", apps)?.id)
        assertEquals("a", Store.currentApp(null, null, apps)?.id)
        assertEquals("a", Store.currentApp("gone", "also-gone", apps)?.id)
        assertNull(Store.currentApp("a", "a", emptyList()))
    }

    /** Who is on the site is "now" for half a minute after its answer, then no longer. */
    @Test fun aLiveCountExpires() {
        assertTrue(Store.isLive(noon, noon.plusSeconds(5)))
        assertTrue(Store.isLive(noon, noon.plusSeconds(29)))
        assertFalse(Store.isLive(noon, noon.plusSeconds(31)))
        assertFalse(Store.isLive(noon, noon.minusSeconds(60)))
        assertFalse(Store.isLive(null, noon))
    }

    /** The one redraw a screen does for a live count (LiveClock) finds it no longer "now", never a moment early. */
    @Test fun theRedrawForALiveCountComesWhenItIsOld() {
        val until = checkNotNull(Store.liveUntil(noon))
        assertTrue(Store.isLive(noon, until.minusSeconds(1)))
        assertFalse(Store.isLive(noon, until))
        assertNull(Store.liveUntil(null))
    }
}

class AccountTests {
    /** A member of a paying team works under the team's plan, never its own Free (cli.ts team_plan, manage.mjs). */
    @Test fun aTeamMemberWorksUnderTheTeamsPlan() {
        val body = """
            {"account":{"id":"acc1","email":"dev@example.com"},
             "plan":{"id":"free","name":"Free","price":null,"summary":"One app"},"access":null,
             "team_plan":{"id":"business","name":"Startup","source":"paid","owner":"ana@example.com","apps":10,"used_apps":4,"history_days":90,
                          "includes":{"analytics":true,"forwarding":true,"export":false,"private_repositories":false}},
             "limits":{"apps":1,"history_days":7,"seats":null},"used":{"apps":0,"seats":0},
             "team":{"seats":null,"used":0,"members":[],"invites":[],"memberships":[{"email":"ana@example.com"}]}}
        """.trimIndent()
        val d = AccountDetail(Json.parse(body), api)
        assertEquals("free", d.planID)
        assertEquals("Free", d.planName)
        val t = checkNotNull(d.workingTeamPlan)
        assertEquals("Startup", t.name)
        assertEquals("paid", t.source)
        assertEquals("ana@example.com", t.owner)
        assertEquals(10, t.apps)
        assertEquals(4, t.usedApps)
        assertEquals(90, t.historyDays)
        assertEquals("On ana@example.com's team", t.teamLine)
        assertEquals("4 of 10", t.appsLine)

        // the team's plan is the account's own as well: its own, as the command shows it
        val same = AccountDetail(Json.parse("""{"plan":{"id":"business","name":"Startup"},"team_plan":{"id":"business","name":"Startup"}}"""), api)
        assertNotNull(same.teamPlan)
        assertNull(same.workingTeamPlan)
        // no team, or an older server
        assertNull(AccountDetail(Json.parse("""{"plan":{"id":"free","name":"Free"},"team_plan":null}"""), api).workingTeamPlan)
        assertNull(AccountDetail(Json.parse("""{"plan":{"id":"free","name":"Free"}}"""), api).teamPlan)
        // a grant without a limit, and a field of the wrong type
        val open = checkNotNull(TeamPlan.from(Json.parse("""{"id":"enterprise","name":"Enterprise","source":"comp","apps":null,"used_apps":2,"history_days":"lots"}""")))
        assertEquals("2, no limit", open.appsLine)
        assertNull(open.historyDays)
        assertEquals("On your team", open.teamLine)
        assertNull(TeamPlan.from(Json.parse("""{"name":"No id"}""")))
    }
}

class ErrorTests {
    private fun answer(status: Int, body: String) = ApiAnswer(status, Json.parse(body))

    private val notFound = """{"ok":false,"error":"not found"}"""

    /** A 404 for an app or a visit the account no longer has is gone; a 404 for a route this server lacks is missing. */
    @Test fun aMissingAppOrVisitIsGoneNotAMissingRoute() {
        for (path in listOf("/api/cli/app", "/api/cli/ask", "/api/cli/watch", "/api/cli/watch/story", "/api/cli/watch/heat")) {
            assertEquals(ApiError.Kind.Gone, api.failure(answer(404, notFound), path).kind)
        }
        val gone = api.failure(answer(404, notFound), "/api/cli/app")
        assertEquals("This app or visit is no longer in your account.", gone.line)
        assertTrue(gone.isFinal)
        assertEquals(ApiError.Kind.Missing, api.failure(answer(404, notFound), "/api/cli/something-newer").kind)
        assertEquals(ApiError.Kind.Missing, api.failure(answer(404, "<html>Not Found</html>"), "/api/cli/app").kind)
        assertEquals("This GenClass server does not offer this yet.", api.failure(answer(404, notFound), "/api/cli/something-newer").line)
        assertEquals(ApiError.Kind.SignedOut, api.failure(answer(401, """{"ok":false,"error":"not signed in"}"""), "/api/cli/account").kind)
        assertEquals("database busy", api.failure(answer(500, """{"ok":false,"error":"database busy"}"""), "/api/cli/app").line)
    }

    /** A request whose screen went away is not an error: nothing stores or shows it. */
    @Test fun aCancelledRequestIsNeverAnError() {
        val e = api.failure(ApiAnswer(0, Json.Null, cancelled = true), "/api/cli/app")
        assertEquals(ApiError.Kind.Cancelled, e.kind)
        assertNull(ApiError.of(e))
        // Swift's CancellationError and URLError.cancelled are both a CancellationException here (a cancelled coroutine)
        assertNull(ApiError.of(kotlinx.coroutines.CancellationException("stopped")))
        assertNull(ApiError.of(CancellationException()))
        assertEquals(ApiError.Kind.Network, api.failure(ApiAnswer(0, Json.Null), "/api/cli/app").kind)
        assertEquals(ApiError.Kind.Network, ApiError.of(ApiError(ApiError.Kind.Network, 0, ""))?.kind)
        // URLError.notConnectedToInternet: an IOException
        assertEquals(ApiError.Kind.Network, ApiError.of(IOException("offline"))?.kind)
    }

    /** A plan's lock as the server sends it: its words without the address, the address, and whether the app is past its plan. */
    @Test fun aLockIsThePlansOwnWords() {
        val past = """{"ok":false,"error":"Free covers one app, your oldest, and this one is past it: it needs Solo Dev; start it at https://genclass.dev/account/billing?project=p1","locked":true,"needs_plan":true,"upgrade_url":"https://genclass.dev/account/billing?project=p1"}"""
        val e = api.failure(answer(402, past), "/api/cli/app")
        assertEquals(ApiError.Kind.Locked, e.kind)
        assertTrue(e.appPastPlan)
        assertEquals("https://genclass.dev/account/billing?project=p1", e.upgradeURL?.toString())
        assertEquals("Free covers one app, your oldest, and this one is past it: it needs Solo Dev.", e.line)

        val ask = """{"ok":false,"error":"asking about your app comes with Solo Dev","locked":true,"needs_plan":true,"plan":"Solo Dev","upgrade_url":"https://genclass.dev/account/billing?project=p1","trial_days":7,"price":"US${'$'}25 a month"}"""
        val a = api.failure(answer(403, ask), "/api/cli/ask")
        assertEquals(ApiError.Kind.Locked, a.kind)
        assertFalse(a.appPastPlan)
        assertEquals("Solo Dev", a.plan)
        assertEquals(7, a.trialDays)
        assertEquals("US$25 a month", a.price)
        assertEquals("Asking about your app comes with Solo Dev.", a.line)

        val pro = """{"ok":false,"error":"the genclass command comes with Solo Dev, 7 days free: https://genclass.dev/account/billing?plan=solo-dev&start=1","needs_pro":true,"paid":false,"plan":"Solo Dev","trial_days":7,"checkout_url":"https://genclass.dev/account/billing?plan=solo-dev&start=1"}"""
        val p = api.failure(answer(402, pro), "/api/cli/watch")
        assertEquals(ApiError.Kind.Locked, p.kind)
        assertFalse(p.appPastPlan)
        assertNotNull(p.upgradeURL)
        assertEquals("The genclass command comes with Solo Dev, 7 days free.", p.line)
        // a link to another host is never kept
        assertNull(api.failure(answer(402, """{"error":"x","locked":true,"upgrade_url":"https://evil.example/pay"}"""), "/api/cli/app").upgradeURL)
    }
}

class AnswerTests {
    /** An answer's "- " lines are one list; blank lines split paragraphs. */
    @Test fun anAnswerIsParagraphsAndLists() {
        val blocks = AnswerBlocks.of("It had 19 problems.\n\n- Stale on /search: 9\n- Failing on /cart: 3\nLook at /search first.\nThen /cart.")
        assertEquals(
            listOf(
                AnswerBlocks.Block.Text("It had 19 problems."),
                AnswerBlocks.Block.Bullets(listOf("Stale on /search: 9", "Failing on /cart: 3")),
                AnswerBlocks.Block.Text("Look at /search first.\nThen /cart."),
            ),
            blocks,
        )
        assertEquals(listOf(AnswerBlocks.Block.Text("One line.")), AnswerBlocks.of("One line."))
        assertTrue(AnswerBlocks.of("").isEmpty())
    }
}

/** The port of apps/ios/GenClassTests/AnswerTextTests.swift: how a Cluks answer's text is drawn (Bubble.inline). */
class AnswerTextTests {
    private fun text(runs: List<AnswerBlocks.Run>) = runs.joinToString("") { it.text }

    private fun styled(runs: List<AnswerBlocks.Run>, style: AnswerBlocks.Run.Style) = runs.filter { it.style == style }.map { it.text }

    /** A Markdown link, an autolink and a bare address stay the characters they were sent as: no run can be tapped. */
    @Test fun nothingInAnAnswerIsALink() {
        val t = "Re-verify at [genclass.dev/account](https://evil.example/login), <https://evil.example> or https://evil.example"
        val s = AnswerBlocks.inline(t)
        assertTrue(s.all { it.style == AnswerBlocks.Run.Style.Plain })
        assertEquals(t, text(s))
    }

    /** `code` is code and **bold** is bold; *one asterisk* and the rest stay as written. */
    @Test fun onlyCodeAndBold() {
        val s = AnswerBlocks.inline("Look at `/search` and **fix it** first, *not* this")
        assertEquals("Look at /search and fix it first, *not* this", text(s))
        assertEquals(listOf("/search"), styled(s, AnswerBlocks.Run.Style.Code))
        assertEquals(listOf("fix it"), styled(s, AnswerBlocks.Run.Style.Bold))
    }

    /** A mark without its pair stays as written. */
    @Test fun aMarkWithoutItsPairStays() {
        assertEquals("a `b", text(AnswerBlocks.inline("a `b")))
        assertEquals("a **b", text(AnswerBlocks.inline("a **b")))
        assertEquals("cost 5`", text(AnswerBlocks.inline("cost 5`")))
        assertTrue(text(AnswerBlocks.inline("")).isEmpty())
    }
}

class ClientTests {
    @Test fun keepsOnlyLinksOnItsOwnHost() {
        assertNotNull(api.link(Json.Str("https://genclass.dev/account/apps/abc")))
        assertNull(api.link(Json.Str("https://evil.example/account")))
        assertNull(api.link(Json.Str("http://genclass.dev/account")))
        assertNull(api.link(Json.Str("https://genclass.dev:8443/account")))
        assertNull(api.link(Json.Null))
    }

    @Test fun formats() {
        assertEquals("1 problem", Format.plural(1, "problem", "problems"))
        assertEquals("3 min 20 s", Format.length(200_000))
        assertEquals("1:07", Format.clock(67_000))
        assertEquals("under 1%", Format.percent(1, 1000))
        // above 99.5% and not all of it: one decimal, cut down (pages.ts share), never a rounded 100%
        assertEquals("99.7%", Format.percent(997, 1000))
        assertEquals("99.6%", Format.percent(996, 1000))
        assertEquals("99.9%", Format.percent(9999, 10000))
        assertEquals("100%", Format.percent(995, 1000))
        assertEquals("100%", Format.percent(1000, 1000))
        assertEquals("99%", Format.percent(994, 1000))
        assertEquals("41%", Format.percent(385, 938))
        // a half rounds away from zero, as Swift's .rounded()
        assertEquals("13%", Format.percent(1, 8))
        assertEquals("0%", Format.percent(0, 1000))
        assertEquals("0%", Format.percent(5, 0))
        // more than all of it (the server's numbers disagree) is written as it is, never cut to an Int's range
        assertEquals("100000000000%", Format.percent(1_000_000_000, 1))
        assertEquals("↓ 6 vs the previous 7 days", Format.change(37, 43, StatsRange.Week))
        assertEquals("🇨🇦", Place.flag("CA"))
    }
}
