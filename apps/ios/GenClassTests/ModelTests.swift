// The app reads genclass.dev's answers the way the dashboard and the genclass command do. The fixtures are real
// answers: Fixtures/sample-*.json is GET https://genclass.dev/api/projects/sample (the public sample dashboard,
// simulated data; apps/ios/dev/README.md says how to refresh them). The other tests build their answers inline, in
// the server's own shapes (telemetry-worker/src/cli.ts, dashboard.ts, auth.ts lockedJson). The Store's choices (the
// most used app, the current app, a live count's age) are tested through its pure static functions, so no test
// touches the Keychain or the disk copy.

import Foundation
import Testing
@testable import GenClass

private final class Here {}

private let api = APIClient(host: URL(string: "https://genclass.dev")!, token: nil)

private func fixture(_ name: String) throws -> JSON {
    let url = try #require(Bundle(for: Here.self).url(forResource: name, withExtension: "json"))
    let json = JSON(data: try Data(contentsOf: url))
    #expect(!json.isNull)
    return json
}

struct StatsTests {
    @Test func readsTheSampleDashboard() throws {
        let s = AppStats(json: try fixture("sample-7d"), api: api)
        #expect(s.name == "Sample storefront (simulated data)")
        #expect(s.range == .week)
        #expect(s.demo)
        #expect(s.pageLoads == 1793)
        #expect(s.found == 37)
        #expect(s.fixedLive == 10)
        #expect(s.checks == 26)
        #expect(s.visits == 938)
        #expect(s.pageViews == 2438)
        #expect(s.before("detections") == 43)
        #expect(s.series.count == 7)
        #expect(s.series.first?.date != nil)
        #expect(s.series.first?.kinds["duplicate"] == 2)
        #expect(s.funnels.first?.counts == [488, 178, 84])
        #expect(s.agent.found == 3)
        #expect(s.lastEvent != nil)
    }

    @Test func splitsAProblemIntoItsKindAndItsPage() throws {
        let s = AppStats(json: try fixture("sample-7d"), api: api)
        let top = try #require(s.issues.first)
        // the most frequent first: stale responses on /search, 9 times
        #expect(top.kind == "stale")
        #expect(top.route == "/search")
        #expect(top.count == 9)
        #expect(top.source == .found)
        #expect(s.issues.contains { $0.source == .check && $0.kind == "scroll-lock-stuck" && $0.route == "/products/:id" })
        #expect(Kinds.info(top).name == "Stale responses")
    }

    @Test func readsHourBuckets() throws {
        let s = AppStats(json: try fixture("sample-24h"), api: api)
        #expect(s.range == .day)
        #expect(s.series.count == 24)
        #expect(s.series.allSatisfy { $0.date != nil })
    }

    @Test func neverKeepsTheAppKeyInTheDiskCopy() throws {
        let s = AppStats(json: try fixture("sample-7d"), api: api)
        #expect(s.source["token"].isNull)
        #expect(s.source["name"].string == s.name)
    }

    @Test func aMissingFieldIsEmptyNotAnError() {
        let s = AppStats(json: .object([:]), api: api)
        #expect(s.pageLoads == 0)
        #expect(s.issues.isEmpty)
        #expect(s.issueKinds.isEmpty)
        #expect(s.withoutPageNote == nil)
        #expect(s.problemsLimit == nil)
        // nothing sent at all: waiting, never Healthy
        #expect(Verdict(s).title == "Waiting for the first page load")
        let o = Overview(json: JSON(data: Data("not json".utf8)), api: api)
        #expect(o.projects.isEmpty)
        #expect(AccountDetail(json: .null, api: api).workingTeamPlan == nil)
    }

    /** A number too big for an Int, or negative, is a count the app can still add up and show: never a crash. */
    @Test func aHugeNumberIsCappedNotACrash() {
        let s = AppStats(json: .object([
            "totals": .object(["sessions": .number(1e300), "detections": .number(1e19), "checks": .number(-5)]),
            "previous": .object(["detections": .number(1e300)]),
            "series": .array([.object(["bucket": .string("2026-12-03"), "sessions": .number(1e300)])]),
        ]), api: api)
        #expect(s.pageLoads == JSON.most)
        #expect(s.found == JSON.most)
        #expect(s.checks == 0)
        #expect(s.problems == JSON.most)
        #expect(s.before("detections") == JSON.most)
        #expect(s.series.first?.pageLoads == JSON.most)
        #expect(JSON.number(1e300).count == JSON.most)
        #expect(JSON.number(2.6).count == 3)
        #expect(JSON.number(-1).count == 0)
        _ = Verdict(s)
        #expect(TeamPlan(json: .object(["id": .string("startup"), "used_apps": .number(1e300)]))?.usedApps == JSON.most)
    }

    /** A day bucket charts on its own calendar day on the phone: "2026-11-29" is Nov 29 in any time zone (pages.ts label). */
    @Test func dayBucketsAreTheirOwnCalendarDay() throws {
        let s = AppStats(json: try fixture("sample-7d"), api: api)
        let first = try #require(s.series.first?.date)
        #expect(s.series.first?.bucket == "2026-11-29")
        #expect(Calendar.current.dateComponents([.month, .day, .hour], from: first) == DateComponents(month: 11, day: 29, hour: 0))
        for zone in ["America/Toronto", "America/Los_Angeles", "Asia/Tokyo", "UTC"] {
            var cal = Calendar(identifier: .gregorian)
            cal.timeZone = try #require(TimeZone(identifier: zone))
            let d = try #require(Dates.parse("2026-12-03", calendar: cal))
            #expect(cal.dateComponents([.year, .month, .day, .hour, .minute], from: d) == DateComponents(year: 2026, month: 12, day: 3, hour: 0, minute: 0))
        }
        // an hour bucket stays the UTC hour it names, shown in the phone's own time
        var toronto = Calendar(identifier: .gregorian)
        toronto.timeZone = try #require(TimeZone(identifier: "America/Toronto"))
        #expect(Dates.parse("2026-12-05T02", calendar: toronto) == Dates.parse("2026-12-05T02:00:00Z"))
        #expect(Dates.day("2026-02-31") == nil)
        #expect(Dates.day("2026-1-03") == nil)
        #expect(Dates.day("not a day") == nil)
    }
}

struct ProblemKindTests {
    private let seen: JSON = .string("2026-12-01T10:00:00Z")

    /** "To fix" is per kind, what stops visitors first: the order packages/cli/src/kinds.mjs problemList gives this sample. */
    @Test func toFixIsPerKindLikeTheDashboard() throws {
        let s = AppStats(json: try fixture("sample-7d"), api: api)
        let kinds = s.issueKinds
        #expect(kinds.map(\.kind) == ["scroll-lock-stuck", "duplicate", "failing", "conflict", "stale", "click-blocked", "text-invisible", "slow", "image-broken"])
        #expect(kinds.map(\.count) == [12, 9, 8, 3, 12, 2, 7, 5, 5])
        #expect(kinds[0].source == .check)
        let dup = kinds[1]
        #expect(dup.pages.map(\.route) == ["/checkout", "/cart", "/products/:id"])
        #expect(dup.pages.map(\.count) == [5, 3, 1])
        #expect(dup.issue.count == 9)
        #expect(dup.issue.route == "")
        #expect(Kinds.info(kinds[4]).name == "Stale responses")
        #expect(s.problems == 63)
        #expect(s.withoutPageNote == nil)
        // the per-page rows stay for the Problems part
        #expect(s.issues.first?.route == "/search")
    }

    @Test func aKindSpreadOverManyPagesRanksByItsTotal() {
        var perPage: [JSON] = (0 ..< 20).map { .object(["key": .string("inconsistent\t/p\($0)"), "count": .number(2)]) }
        perPage.append(.object(["key": .string("stale\t/search"), "count": .number(30)]))
        let s = AppStats(json: .object([
            "lastEvent": seen,
            "totals": .object(["detections": .number(80), "detectionsWithPage": .number(70)]),
            "breakdowns": .object([
                "detect_diagnosis": .array([
                    .object(["key": .string("stale"), "count": .number(30)]),
                    .object(["key": .string("inconsistent"), "count": .number(40)]),
                    .object(["key": .string("expected"), "count": .number(99)]),
                    .object(["key": .string("failing"), "count": .number(10)]),
                ]),
                "detect_issue": .array(perPage),
            ]),
            // a kind with no page in the per-page list takes its pages from the latest detections (pages.ts whereOf)
            "recent": .array([
                .object(["kind": .string("detect"), "diagnosis": .string("failing"), "route": .string("/cart")]),
                .object(["kind": .string("detect"), "diagnosis": .string("failing"), "route": .string("/cart")]),
                .object(["kind": .string("possible"), "diagnosis": .string("failing"), "route": .string("/")]),
            ]),
        ]), api: api)
        #expect(s.issueKinds.map(\.kind) == ["failing", "inconsistent", "stale"])
        #expect(s.issueKinds[1].pages.count == 20)
        #expect(s.issueKinds[0].pages.map(\.route) == ["/cart"])
        #expect(s.issueKinds[0].pages.first?.count == 2)
        #expect(s.issues.first?.kind == "stale")
        #expect(s.foundWithoutPage == 10)
        #expect(s.withoutPageNote == "10 problems arrived without a page.")
    }

    @Test func theProblemsLimitIsReadAsSent() {
        let s = AppStats(json: .object(["locked": .object(["limit": .object([
            "limit": .number(5000), "used": .number(5210), "held": .number(210), "from": .string("2026-12-03"),
            "plan": .string("Solo Dev"), "upgrade_url": .string("https://genclass.dev/account/billing"), "trial_days": .number(7),
        ])])]), api: api)
        let l = s.problemsLimit
        #expect(l?.held == 210)
        #expect(l?.plan == "Solo Dev")
        #expect(l?.trialDays == 7)
        #expect(l?.upgradeURL != nil)
        #expect(l.flatMap { $0.from }.map { Calendar.current.component(.day, from: $0) } == 3)
    }

    /** A plan without fixes (`locked.prompts`, cli.ts lockPrompts) is read, so no screen shows a fix the dashboard hides. */
    @Test func aPlanWithoutFixesIsRead() {
        let locked = AppStats(json: .object(["locked": .object(["prompts": .object([
            "plan": .string("Solo Dev"), "upgrade_url": .string("https://genclass.dev/account/billing"),
        ])])]), api: api)
        #expect(locked.promptsLock?.plan == "Solo Dev")
        #expect(locked.promptsLock?.upgradeURL != nil)
        #expect(AppStats(json: .object([:]), api: api).promptsLock == nil)
    }

    /** "Fixed live" and its line are the dashboard's tile: the undone share in guard or heal mode, else Observe mode. */
    @Test func theLineUnderFixedLiveIsTheDashboards() throws {
        let sample = AppStats(json: try fixture("sample-7d"), api: api)
        #expect(sample.fixedLiveNote == nil)
        #expect(sample.fixedLiveTotal == 10)
        #expect(sample.checkFixesApplied == 14)
        #expect(sample.didOnPage.map(\.key) == ["check_fix", "coalesce", "discard"])
        #expect(sample.didOnPage.first?.count == 14)
        #expect(Kinds.action("check_fix") == "Fixed a measured check")

        func breakdown(_ pairs: [(String, Int)]) -> JSON {
            .array(pairs.map { .object(["key": .string($0.0), "count": .number(Double($0.1))]) })
        }
        let guarding = AppStats(json: .object([
            "lastEvent": seen,
            "totals": .object(["detections": .number(8), "interventions": .number(12), "checks": .number(3)]),
            "breakdowns": .object([
                "mode": breakdown([("guard", 90), ("observe", 10)]),
                "action_outcome": breakdown([("applied", 12), ("undone", 3)]),
                "check_fix": breakdown([("applied", 2), ("undone", 0)]),
            ]),
        ]), api: api)
        #expect(guarding.acting)
        #expect(guarding.fixedLiveNote == "25% undone")
        #expect(guarding.fixedLiveTotal == 14)
        let observing = AppStats(json: .object([
            "lastEvent": seen,
            "totals": .object(["detections": .number(37)]),
            "breakdowns": .object(["mode": breakdown([("observe", 100)])]),
        ]), api: api)
        #expect(!observing.acting)
        #expect(observing.fixedLiveNote == "Observe mode")
    }

    /** Pages per visit and one-page visits come from the visits table, as on the dashboard. */
    @Test func visitsAreTheDashboards() throws {
        let s = AppStats(json: try fixture("sample-7d"), api: api)
        #expect(s.visits == 938)
        #expect(s.visitSessions == 938)
        #expect(s.pagesPerVisit == "2.6")
        #expect(s.onePageVisits == "41%")
        #expect(!s.visitsNeedNewestRuntime)
        // page views without visits: an older runtime, not zero visits
        let older = AppStats(json: .object(["lastEvent": seen, "totals": .object(["ix_views": .number(500), "ix_sessions": .number(0)])]), api: api)
        #expect(older.visitsNeedNewestRuntime)
        #expect(older.pagesPerVisit == nil)
        #expect(older.onePageVisits == nil)
        let even = AppStats(json: .object(["visits": .object(["sessions": .number(10), "pages": .number(30), "bounces": .number(0)])]), api: api)
        #expect(even.pagesPerVisit == "3")
    }
}

struct VerdictTests {
    /** `kind`: which measured check the `checks` are */
    private func stats(loads: Int, found: Int = 0, fixed: Int = 0, checks: Int = 0, kind: String = "image-broken", errors: Int = 0, rage: Int = 0, more: [String: JSON] = [:]) -> AppStats {
        var j: [String: JSON] = [
            "range": .string("7d"), "lastEvent": .string("2026-12-01T10:00:00Z"),
            "totals": .object(["sessions": .number(Double(loads)), "detections": .number(Double(found)), "interventions": .number(Double(fixed)), "checks": .number(Double(checks)), "errors": .number(Double(errors)), "ix_rage": .number(Double(rage))]),
            "breakdowns": .object(["check_kind": .array(checks > 0 ? [.object(["key": .string(kind), "count": .number(Double(checks))])] : [])]),
        ]
        j.merge(more) { _, new in new }
        return AppStats(json: .object(j), api: api)
    }

    /** An app that never sent anything is waiting for its first page load: no status word, no colour, never Healthy. */
    @Test func anAppThatSentNothingIsWaiting() {
        let none = AppStats(json: .object(["range": .string("24h"), "totals": .object(["sessions": .number(0)])]), api: api)
        #expect(none.waiting)
        let v = Verdict(none)
        #expect(v.waiting)
        #expect(v.title == "Waiting for the first page load")
        #expect(v.level != .ok)
        #expect(!["Healthy", "Minor issues", "Needs attention", "Serious", "Critical"].contains(v.title))
        // once it has sent something, a quiet period is Healthy
        let quiet = stats(loads: 0)
        #expect(!quiet.waiting)
        #expect(Verdict(quiet).title == "Healthy")
        #expect(!Verdict(quiet).waiting)
    }

    /** The dashboard's degrees (telemetry-worker/src/pages.ts verdict). */
    @Test func degrees() {
        #expect(Verdict(stats(loads: 1000)).title == "Healthy")
        #expect(Verdict(stats(loads: 1000, found: 4)).title == "Minor issues") // under 1 in 200
        #expect(Verdict(stats(loads: 1000, found: 5)).title == "Needs attention") // 1 in 200
        #expect(Verdict(stats(loads: 1000, found: 20)).title == "Serious") // 1 in 50
        #expect(Verdict(stats(loads: 1000, found: 100)).title == "Critical") // 1 in 10
        #expect(Verdict(stats(loads: 1000, found: 8, fixed: 8)).detail == "All fixed live, not yet in the code")
        #expect(Verdict(stats(loads: 1000, checks: 99)).title == "Minor issues")
        #expect(Verdict(stats(loads: 1000, checks: 100)).title == "Needs attention")
        #expect(Verdict(stats(loads: 1000, errors: 1)).title == "Needs attention")
        // without page loads to compare, the count alone
        #expect(Verdict(stats(loads: 0, found: 9)).title == "Minor issues")
        #expect(Verdict(stats(loads: 0, found: 10)).title == "Needs attention")
        #expect(Verdict(stats(loads: 0, found: 100)).title == "Serious")
        #expect(Verdict(stats(loads: 0, found: 1000)).title == "Critical")
    }

    /** How a page looks never makes an app need attention, however often it is seen. */
    @Test func cosmeticIssuesStayMinor() {
        let v = Verdict(stats(loads: 1000, checks: 900, kind: "layout-shift"))
        #expect(v.title == "Minor issues")
        #expect(v.detail == "900 cosmetic issues, on 90% of page loads")
        #expect(Verdict(stats(loads: 0, checks: 5000, kind: "ad-heavy")).title == "Minor issues")
        // a check the app does not know (a newer runtime) is not called cosmetic
        #expect(Verdict(stats(loads: 1000, checks: 100, kind: "something-new")).title == "Needs attention")
    }

    /** Problems only the recordings show, rage clicks and a site that went quiet are never "Healthy". */
    @Test func whatTheTotalsDoNotCount() {
        let seen = Verdict(stats(loads: 1000, more: ["recorded": .number(3)]))
        #expect(seen.title == "Minor issues")
        #expect(seen.detail == "3 problems in recordings")
        #expect(Verdict(stats(loads: 1000, rage: 5)).detail == "5 rage clicks in the last 7 days")
        #expect(Verdict(stats(loads: 1000, rage: 4)).title == "Healthy")
        #expect(Verdict(stats(loads: 1000, rage: 9, more: ["recorded_rage": .bool(true)])).title == "Healthy")
        #expect(Verdict(stats(loads: 0, more: ["silent": .bool(true)])).title == "Nothing arrived")
        // a share is only said when it is one
        #expect(Verdict(stats(loads: 2, found: 7)).detail == "7 problems not fixed live")
    }

    @Test func theSampleNeedsAttention() throws {
        let v = Verdict(AppStats(json: try fixture("sample-7d"), api: api))
        #expect(v.title == "Needs attention")
        #expect(v.detail == "27 problems not fixed live, on 2% of page loads")
    }
}

struct DefaultAppTests {
    private let noon = Date(timeIntervalSince1970: 1_800_000_000)

    /** The default app is the most used one: the most page loads. */
    @Test func theMostUsedAppIsTheDefault() {
        #expect(Store.mostUsed([("docs", 18, nil), ("store", 64, nil), ("blog", 3, nil)]) == "store")
        #expect(Store.mostUsed([("only", 0, nil)]) == "only")
        #expect(Store.mostUsed([]) == nil)
    }

    @Test func aTieGoesToTheLatestPageLoadThenTheEarlierInTheList() {
        #expect(Store.mostUsed([("a", 5, noon), ("b", 5, noon.addingTimeInterval(60))]) == "b")
        #expect(Store.mostUsed([("a", 0, nil), ("b", 0, noon)]) == "b")
        #expect(Store.mostUsed([("a", 5, noon), ("b", 5, noon)]) == "a")
        #expect(Store.mostUsed([("a", 0, nil), ("b", 0, nil)]) == "a")
    }

    /** Decided for the refresh's own period, only while it is the one shown and once every app's numbers answered. */
    @Test func theMostUsedAppIsDecidedForItsOwnPeriod() {
        let a = Project(id: "a", name: "A"), b = Project(id: "b", name: "B"), c = Project(id: "c", name: "C")
        func loads(_ n: Int, _ r: StatsRange) -> AppStats {
            AppStats(json: .object(["range": .string(r.rawValue), "lastEvent": .string("2026-12-01T10:00:00Z"), "totals": .object(["sessions": .number(Double(n))])]), api: api)
        }
        var stats: [StatsKey: AppStats] = [
            StatsKey(app: "a", range: .day): loads(50, .day),
            StatsKey(app: "b", range: .day): loads(10, .day),
            StatsKey(app: "b", range: .week): loads(400, .week),
        ]
        #expect(Store.mostUsed(in: .day, shown: .day, apps: [a, b], stats: stats, finalFailures: []) == "a")
        // the period changed while that refresh ran: no decision from a period no longer shown
        #expect(Store.mostUsed(in: .day, shown: .week, apps: [a, b], stats: stats, finalFailures: []) == nil)
        // the week's numbers are only partly in: wait for them
        #expect(Store.mostUsed(in: .week, shown: .week, apps: [a, b], stats: stats, finalFailures: []) == nil)
        stats[StatsKey(app: "a", range: .week)] = loads(100, .week)
        #expect(Store.mostUsed(in: .week, shown: .week, apps: [a, b], stats: stats, finalFailures: []) == "b")
        // an app whose numbers cannot come (its plan's lock) counts as none; one that failed for a moment waits
        #expect(Store.mostUsed(in: .week, shown: .week, apps: [a, b, c], stats: stats, finalFailures: ["c"]) == "b")
        #expect(Store.mostUsed(in: .week, shown: .week, apps: [a, b, c], stats: stats, finalFailures: []) == nil)
        #expect(Store.mostUsed(in: .week, shown: .week, apps: [c], stats: stats, finalFailures: ["c"]) == nil)
    }

    /** Once decided, the most used app stays through a new period or a pull; it is decided again only when it leaves. */
    @Test func theMostUsedAppIsDecidedOnce() {
        let apps = [Project(id: "a", name: "A"), Project(id: "b", name: "B")]
        #expect(Store.decidesMain(nil, decided: false, in: apps))
        #expect(Store.decidesMain("a", decided: false, in: apps))
        #expect(!Store.decidesMain("a", decided: true, in: apps))
        // the app decided left the account (deleted, moved): decided again
        #expect(Store.decidesMain("gone", decided: true, in: apps))
        #expect(Store.decidesMain(nil, decided: true, in: apps))
    }

    /** The current app is the one picked; when the pick leaves the account, the most used one; then the first. */
    @Test func theCurrentAppFallsBackToTheMostUsedWhenThePickIsGone() {
        let apps = [Project(id: "a", name: "A"), Project(id: "b", name: "B"), Project(id: "c", name: "C")]
        #expect(Store.currentApp(picked: "c", main: "b", in: apps)?.id == "c")
        #expect(Store.currentApp(picked: "gone", main: "b", in: apps)?.id == "b")
        #expect(Store.currentApp(picked: nil, main: "b", in: apps)?.id == "b")
        #expect(Store.currentApp(picked: nil, main: nil, in: apps)?.id == "a")
        #expect(Store.currentApp(picked: "gone", main: "also-gone", in: apps)?.id == "a")
        #expect(Store.currentApp(picked: "a", main: "a", in: []) == nil)
    }

    /** Who is on the site is "now" for half a minute after its answer, then no longer. */
    @Test func aLiveCountExpires() {
        #expect(Store.isLive(noon, now: noon.addingTimeInterval(5)))
        #expect(Store.isLive(noon, now: noon.addingTimeInterval(29)))
        #expect(!Store.isLive(noon, now: noon.addingTimeInterval(31)))
        #expect(!Store.isLive(noon, now: noon.addingTimeInterval(-60)))
        #expect(!Store.isLive(nil, now: noon))
    }

    /** The one redraw a screen does for a live count (LiveClock) finds it no longer "now", never a moment early. */
    @Test func theRedrawForALiveCountComesWhenItIsOld() throws {
        let until = try #require(Store.liveUntil(noon))
        #expect(Store.isLive(noon, now: until.addingTimeInterval(-1)))
        #expect(!Store.isLive(noon, now: until))
        #expect(Store.liveUntil(nil) == nil)
    }
}

struct AccountTests {
    /** A member of a paying team works under the team's plan, never its own Free (cli.ts team_plan, manage.mjs). */
    @Test func aTeamMemberWorksUnderTheTeamsPlan() throws {
        let body = """
        {"account":{"id":"acc1","email":"dev@example.com"},
         "plan":{"id":"free","name":"Free","price":null,"summary":"One app"},"access":null,
         "team_plan":{"id":"business","name":"Startup","source":"paid","owner":"ana@example.com","apps":10,"used_apps":4,"history_days":90,
                      "includes":{"analytics":true,"forwarding":true,"export":false,"private_repositories":false}},
         "limits":{"apps":1,"history_days":7,"seats":null},"used":{"apps":0,"seats":0},
         "team":{"seats":null,"used":0,"members":[],"invites":[],"memberships":[{"email":"ana@example.com"}]}}
        """
        let d = AccountDetail(json: JSON(data: Data(body.utf8)), api: api)
        #expect(d.planID == "free")
        #expect(d.planName == "Free")
        let t = try #require(d.workingTeamPlan)
        #expect(t.name == "Startup")
        #expect(t.source == "paid")
        #expect(t.owner == "ana@example.com")
        #expect(t.apps == 10)
        #expect(t.usedApps == 4)
        #expect(t.historyDays == 90)
        #expect(t.teamLine == "On ana@example.com's team")
        #expect(t.appsLine == "4 of 10")

        // the team's plan is the account's own as well: its own, as the command shows it
        let same = AccountDetail(json: JSON(data: Data(#"{"plan":{"id":"business","name":"Startup"},"team_plan":{"id":"business","name":"Startup"}}"#.utf8)), api: api)
        #expect(same.teamPlan != nil)
        #expect(same.workingTeamPlan == nil)
        // no team, or an older server
        #expect(AccountDetail(json: JSON(data: Data(#"{"plan":{"id":"free","name":"Free"},"team_plan":null}"#.utf8)), api: api).workingTeamPlan == nil)
        #expect(AccountDetail(json: JSON(data: Data(#"{"plan":{"id":"free","name":"Free"}}"#.utf8)), api: api).teamPlan == nil)
        // a grant without a limit, and a field of the wrong type
        let open = try #require(TeamPlan(json: JSON(data: Data(#"{"id":"enterprise","name":"Enterprise","source":"comp","apps":null,"used_apps":2,"history_days":"lots"}"#.utf8))))
        #expect(open.appsLine == "2, no limit")
        #expect(open.historyDays == nil)
        #expect(open.teamLine == "On your team")
        #expect(TeamPlan(json: JSON(data: Data(#"{"name":"No id"}"#.utf8))) == nil)
    }
}

struct ErrorTests {
    private func answer(_ status: Int, _ body: String) -> APIAnswer {
        APIAnswer(status: status, json: JSON(data: Data(body.utf8)))
    }

    private let notFound = #"{"ok":false,"error":"not found"}"#

    /** A 404 for an app or a visit the account no longer has is gone; a 404 for a route this server lacks is missing. */
    @Test func aMissingAppOrVisitIsGoneNotAMissingRoute() {
        for path in ["/api/cli/app", "/api/cli/ask", "/api/cli/watch", "/api/cli/watch/story", "/api/cli/watch/heat"] {
            #expect(api.failure(answer(404, notFound), path: path).kind == .gone)
        }
        let gone = api.failure(answer(404, notFound), path: "/api/cli/app")
        #expect(gone.line == "This app or visit is no longer in your account.")
        #expect(gone.isFinal)
        #expect(api.failure(answer(404, notFound), path: "/api/cli/something-newer").kind == .missing)
        #expect(api.failure(answer(404, "<html>Not Found</html>"), path: "/api/cli/app").kind == .missing)
        #expect(api.failure(answer(404, notFound), path: "/api/cli/something-newer").line == "This GenClass server does not offer this yet.")
        #expect(api.failure(answer(401, #"{"ok":false,"error":"not signed in"}"#), path: "/api/cli/account").kind == .signedOut)
        #expect(api.failure(answer(500, #"{"ok":false,"error":"database busy"}"#), path: "/api/cli/app").line == "database busy")
    }

    /** A request whose screen went away is not an error: nothing stores or shows it. */
    @Test func aCancelledRequestIsNeverAnError() {
        let e = api.failure(APIAnswer(status: 0, json: .null, cancelled: true), path: "/api/cli/app")
        #expect(e.kind == .cancelled)
        #expect(APIError.of(e) == nil)
        #expect(APIError.of(CancellationError()) == nil)
        #expect(APIError.of(URLError(.cancelled)) == nil)
        #expect(api.failure(APIAnswer(status: 0, json: .null), path: "/api/cli/app").kind == .network)
        #expect(APIError.of(APIError(kind: .network, status: 0, message: ""))?.kind == .network)
        #expect(APIError.of(URLError(.notConnectedToInternet))?.kind == .network)
    }

    /** A plan's lock as the server sends it: its words without the address, the address, and whether the app is past its plan. */
    @Test func aLockIsThePlansOwnWords() {
        let past = #"{"ok":false,"error":"Free covers one app, your oldest, and this one is past it: it needs Solo Dev; start it at https://genclass.dev/account/billing?project=p1","locked":true,"needs_plan":true,"upgrade_url":"https://genclass.dev/account/billing?project=p1"}"#
        let e = api.failure(answer(402, past), path: "/api/cli/app")
        #expect(e.kind == .locked)
        #expect(e.appPastPlan)
        #expect(e.upgradeURL?.absoluteString == "https://genclass.dev/account/billing?project=p1")
        #expect(e.line == "Free covers one app, your oldest, and this one is past it: it needs Solo Dev.")

        let ask = #"{"ok":false,"error":"asking about your app comes with Solo Dev","locked":true,"needs_plan":true,"plan":"Solo Dev","upgrade_url":"https://genclass.dev/account/billing?project=p1","trial_days":7,"price":"US$25 a month"}"#
        let a = api.failure(answer(403, ask), path: "/api/cli/ask")
        #expect(a.kind == .locked)
        #expect(!a.appPastPlan)
        #expect(a.plan == "Solo Dev")
        #expect(a.trialDays == 7)
        #expect(a.price == "US$25 a month")
        #expect(a.line == "Asking about your app comes with Solo Dev.")

        let pro = #"{"ok":false,"error":"the genclass command comes with Solo Dev, 7 days free: https://genclass.dev/account/billing?plan=solo-dev&start=1","needs_pro":true,"paid":false,"plan":"Solo Dev","trial_days":7,"checkout_url":"https://genclass.dev/account/billing?plan=solo-dev&start=1"}"#
        let p = api.failure(answer(402, pro), path: "/api/cli/watch")
        #expect(p.kind == .locked)
        #expect(!p.appPastPlan)
        #expect(p.upgradeURL != nil)
        #expect(p.line == "The genclass command comes with Solo Dev, 7 days free.")
        // a link to another host is never kept
        #expect(api.failure(answer(402, #"{"error":"x","locked":true,"upgrade_url":"https://evil.example/pay"}"#), path: "/api/cli/app").upgradeURL == nil)
    }
}

struct AnswerTests {
    /** An answer's "- " lines are one list; blank lines split paragraphs. */
    @MainActor @Test func anAnswerIsParagraphsAndLists() {
        let blocks = Bubble.blocks("It had 19 problems.\n\n- Stale on /search: 9\n- Failing on /cart: 3\nLook at /search first.\nThen /cart.")
        #expect(blocks == [.text("It had 19 problems."), .list(["Stale on /search: 9", "Failing on /cart: 3"]), .text("Look at /search first.\nThen /cart.")])
        #expect(Bubble.blocks("One line.") == [.text("One line.")])
        #expect(Bubble.blocks("").isEmpty)
    }
}

struct ClientTests {
    @Test func keepsOnlyLinksOnItsOwnHost() {
        #expect(api.link(.string("https://genclass.dev/account/apps/abc")) != nil)
        #expect(api.link(.string("https://evil.example/account")) == nil)
        #expect(api.link(.string("http://genclass.dev/account")) == nil)
        #expect(api.link(.string("https://genclass.dev:8443/account")) == nil)
        #expect(api.link(.null) == nil)
    }

    @Test func formats() {
        #expect(Format.plural(1, "problem", "problems") == "1 problem")
        #expect(Format.length(ms: 200_000) == "3 min 20 s")
        #expect(Format.clock(ms: 67_000) == "1:07")
        #expect(Format.percent(1, of: 1000) == "under 1%")
        // above 99.5% and not all of it: one decimal, cut down (pages.ts share), never a rounded 100%
        #expect(Format.percent(997, of: 1000) == "99.7%")
        #expect(Format.percent(996, of: 1000) == "99.6%")
        #expect(Format.percent(9999, of: 10000) == "99.9%")
        #expect(Format.percent(995, of: 1000) == "100%")
        #expect(Format.percent(1000, of: 1000) == "100%")
        #expect(Format.percent(994, of: 1000) == "99%")
        #expect(Format.percent(385, of: 938) == "41%")
        #expect(Format.change(now: 37, before: 43, range: .week) == "↓ 6 vs the previous 7 days")
        #expect(Place.flag("CA") == "🇨🇦")
    }
}
