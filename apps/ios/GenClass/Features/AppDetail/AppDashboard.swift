// One app, as its dashboard shows it: how it is doing, the problems to look at first, what GenClass fixed live, the
// visitors, the recorded visits, the pages' speed and what the coding agent did. Each part is a section the person
// switches between at the top; the numbers are the dashboard's own (GET /api/cli/app). `AppDashboard` is that page,
// and the Overview tab is AppDashboard for the current app (HomeView): there is no page of an app to open, every tab
// already shows the current one.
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
//   that dims or redraws; the "last page load" line ages by itself.
// - An app the plan does not cover, or that is no longer in the account, says so in a plain sentence, without a Try
//   again that cannot help (AppUnavailable).

import Charts
import SwiftUI

enum AppPart: String, CaseIterable, Identifiable {
    case overview = "Overview"
    case problems = "Problems"
    case visitors = "Visitors"
    case visits = "Visits"
    case speed = "Speed"
    case agent = "Agent"

    var id: String { rawValue }
}

/**
 * One app's dashboard for a period: the part picker, the part, and the way to the full dashboard, in a page that pulls
 * to refresh. `refresh` reloads the numbers (the overview's refresh); a pull also asks again for what
 * the part on screen shows on its own (the visits, the page timings). `top` and `bottom` go above and below the parts.
 */
struct AppDashboard<Top: View, Bottom: View>: View {
    @Environment(Store.self) private var store
    @Environment(Session.self) private var session
    var appID: String
    var range: StatsRange
    var refresh: @MainActor @Sendable () async -> Void
    var top: Top
    var bottom: Bottom
    @State private var part: AppPart = .overview
    @State private var picked: PickedProblem? = nil

    init(appID: String, range: StatsRange, refresh: @escaping @MainActor @Sendable () async -> Void, @ViewBuilder top: () -> Top, @ViewBuilder bottom: () -> Bottom) {
        self.appID = appID
        self.range = range
        self.refresh = refresh
        self.top = top()
        self.bottom = bottom()
    }

    var body: some View {
        let stats = store.stats(appID, range)
        let error = store.statsError(appID, range)
        ScrollView {
            VStack(spacing: Theme.gap) {
                top
                // the parts, while the numbers load too; not under a sentence that says the app cannot be shown
                if stats != nil || error == nil {
                    PartPicker(part: $part)
                }
                if let stats {
                    switch part {
                    case .overview: OverviewPart(appID: appID, stats: stats, open: { picked = PickedProblem($0) }, showAll: { part = .problems })
                    case .problems: ProblemsPart(stats: stats, open: { picked = PickedProblem($0) }, openIssue: { picked = PickedProblem($0) })
                    case .visitors: VisitorsPart(stats: stats)
                    case .visits: VisitsPart(appID: appID)
                    case .speed: SpeedPart(appID: appID)
                    case .agent: AgentPart(stats: stats)
                    }
                    if let url = stats.dashboardURL ?? store.app(appID)?.dashboardURL {
                        Link(destination: url) {
                            OpenRow(title: "Open the full dashboard", detail: "On \(session.siteName), in your browser", symbol: "safari")
                        }
                        .panel()
                        .padding(.top, 6)
                    }
                } else if let error {
                    AppUnavailable(title: "Could not load this app", error: error) { Task { await store.loadStats(appID, range, force: true) } }
                } else {
                    LoadingRows(count: 4)
                }
                bottom
            }
            .padding(.horizontal, Theme.side)
            .padding(.vertical, 12)
            .animation(.easeInOut(duration: 0.2), value: part)
        }
        .page()
        .refreshable { [store, appID, part, refresh] in
            let start = Date()
            await refresh()
            await Self.reload(part, app: appID, store: store, since: start)
        }
        .task(id: range) { await store.loadStats(appID, range) }
        .sheet(item: $picked) { p in
            IssueSheet(issue: p.issue, stats: stats, appName: store.app(appID)?.name ?? "", pages: p.pages)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
    }

    /**
     * After a pull: what the part on screen loads on its own is asked for again, so a failed load is retried and the
     * page timings are not the first answer forever. The visits are skipped when the refresh itself just brought them.
     */
    @MainActor
    private static func reload(_ part: AppPart, app: String, store: Store, since: Date) async {
        switch part {
        case .visits:
            if (store.visitsAt[app] ?? .distantPast) < since { await store.loadVisits(app) }
        case .speed:
            await store.loadHeat(app, force: true)
        default:
            break
        }
    }
}

/** A problem the person opened: one kind with its pages (IssueKind), or one problem on one page (Issue). */
private struct PickedProblem: Identifiable {
    var issue: Issue
    var pages: [Issue]?
    var id: String { issue.id }

    init(_ kind: IssueKind) {
        issue = kind.issue
        pages = kind.pages
    }

    init(_ issue: Issue) {
        self.issue = issue
        pages = nil
    }
}

private struct PartPicker: View {
    @Binding var part: AppPart

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(AppPart.allCases) { p in
                    Button {
                        part = p
                    } label: {
                        Text(p.rawValue)
                            .font(.subheadline.weight(part == p ? .semibold : .regular))
                            .foregroundStyle(part == p ? Theme.onGreen : Theme.ink2)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 36)
                            .background(part == p ? Theme.green : Theme.panel, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(part == p ? Color.clear : Theme.rule, lineWidth: 1))
                    }
                    .buttonStyle(Pressable())
                    .accessibilityAddTraits(part == p ? .isSelected : [])
                }
            }
            .padding(.horizontal, Theme.side)
        }
        .padding(.horizontal, -Theme.side)
    }
}

/**
 * Why an app's numbers, visits or timings did not come, in plain words. An app past the apps its plan covers says so
 * with the way to a plan; a part the plan leaves out says the server's sentence (without its address) with the way to
 * a plan; an app or visit no longer in the account says that. None of these offers Try again, which cannot change
 * them; anything else (offline, a server error) does when `retry` is given.
 */
struct AppUnavailable: View {
    @Environment(\.openURL) private var openURL
    var title: String
    var error: APIError
    var retry: (() -> Void)?

    var body: some View {
        if error.appPastPlan {
            Notice(title: "This app is past your plan's apps", text: error.line, action: error.upgradeURL == nil ? nil : "See plans") { seePlans() }
        } else if error.kind == .locked {
            Notice(title: title, text: error.line, action: error.upgradeURL == nil ? nil : "See plans") { seePlans() }
        } else if error.isFinal {
            Notice(title: title, text: error.line)
        } else {
            Notice(title: title, text: error.line, action: retry == nil ? nil : "Try again", run: retry)
        }
    }

    private func seePlans() {
        if let url = error.upgradeURL { openURL(url) }
    }
}

/** The status word, or for an app that has sent nothing yet its plain line in Theme.ink3: no status colour (Verdict.waiting). */
private struct VerdictTitle: View {
    var verdict: Verdict
    var font: Font

    var body: some View {
        if verdict.waiting {
            Text(verdict.title).font(font).foregroundStyle(Theme.ink3)
        } else {
            StatusWord(verdict: verdict, font: font)
        }
    }
}

// ---------------------------------------------------------------------------------------------------- overview

private struct OverviewPart: View {
    var appID: String
    var stats: AppStats
    var open: (IssueKind) -> Void
    var showAll: () -> Void

    var body: some View {
        let v = Verdict(stats)
        VStack(alignment: .leading, spacing: 4) {
            VerdictTitle(verdict: v, font: .title.weight(.bold))
            Text(v.detail).font(.subheadline).foregroundStyle(Theme.ink2)
            if !v.waiting { SeenLine(appID: appID, last: stats.lastEvent).padding(.top, 2) }
            if stats.demo {
                Text("Simulated data").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
            }
        }
        .panel(padding: 16)

        if !v.waiting {
            TileGrid {
                GridRow {
                    StatTile(label: "Page loads", value: Format.number(stats.pageLoads), note: Format.change(now: stats.pageLoads, before: stats.before("sessions"), range: stats.range)).tile()
                    // the model's problems and the measured checks', against the same two before (pages.ts tiles, problemsOf)
                    StatTile(label: "Problems found", value: Format.number(stats.problems), note: Format.change(now: stats.problems, before: stats.before("detections").map { $0 + (stats.before("checks") ?? 0) }, range: stats.range)).tile()
                }
                GridRow {
                    StatTile(label: "Fixed live", value: Format.number(stats.fixedLiveTotal), note: stats.fixedLiveNote, tint: Theme.green).tile()
                    // the dashboard's fourth usage card: visits when the app sends them, else the possible issues (pages.ts usage)
                    let visits = stats.total("ix_sessions")
                    if visits > 0 || stats.series.contains(where: { $0.visits > 0 }) {
                        StatTile(label: "Visits", value: Format.number(visits), note: Format.change(now: visits, before: stats.before("ix_sessions"), range: stats.range)).tile()
                    } else {
                        StatTile(label: "Possible issues", value: Format.number(stats.possible), note: "not counted as problems").tile()
                    }
                }
            }

            if stats.series.contains(where: { $0.found + $0.checks > 0 }) {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Problems over time").sectionLabel()
                    ProblemsChart(stats: stats).frame(height: 170)
                }
                .panel()
            }

            // the dashboard's "To fix": the first three kinds that are not cosmetic (pages.ts advisor)
            let kinds = stats.issueKinds
            let first = Array(kinds.filter { $0.impact != .cosmetic }.prefix(3))
            if first.isEmpty, !kinds.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Only cosmetic issues").sectionLabel()
                        Button("All \(kinds.count)", action: showAll).font(.footnote.weight(.semibold)).foregroundStyle(Theme.green)
                    }
                    Text("Everything found is cosmetic: it changes how pages look, not what visitors can do.").font(.subheadline).foregroundStyle(Theme.ink2)
                }
                .panel()
            } else if !first.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text("To fix").sectionLabel()
                        if kinds.count > first.count {
                            Button("All \(kinds.count)", action: showAll).font(.footnote.weight(.semibold)).foregroundStyle(Theme.green)
                        }
                    }
                    ForEach(first) { k in
                        IssueKindRow(kind: k) { open(k) }
                        if k.id != first.last?.id { Divider().overlay(Theme.rule) }
                    }
                }
                .panel()
                // the lists stopped at the plan's problems a month: the dashboard's banner says so on its overview too
                if let limit = stats.problemsLimit { LimitLine(limit: limit) }
            } else if stats.problems > 0 {
                UnlistedProblems(stats: stats)
            }
            if stats.recorded > 0 { RecordedLine(stats: stats) }

            let did = stats.didOnPage
            if !did.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    Text("What GenClass did on the page").sectionLabel()
                    BarList(rows: did.map { BarList.Row(id: $0.key, title: Kinds.action($0.key), count: $0.count, tint: Theme.green) })
                }
                .panel()
            }

            if !stats.recent.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Latest").sectionLabel()
                    ForEach(stats.recent.prefix(8)) { e in
                        HStack(alignment: .center, spacing: 10) {
                            Rectangle().fill(Theme.kind(e.kind)).frame(width: 3, height: 30)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(Kinds.type(e.kind).name).font(.subheadline).foregroundStyle(Theme.ink)
                                Text(e.route).font(.caption.monospaced()).foregroundStyle(Theme.ink3).lineLimit(1).truncationMode(.middle)
                            }
                            Spacer(minLength: 8)
                            VStack(alignment: .trailing, spacing: 1) {
                                Text(Format.ago(e.at)).font(.caption).foregroundStyle(Theme.ink3)
                                if e.acted { Text("Fixed live").font(.caption.weight(.semibold)).foregroundStyle(Theme.green) }
                            }
                        }
                        .padding(.vertical, 5)
                        .accessibilityElement(children: .combine)
                    }
                }
                .panel()
            }
        }
    }
}

/**
 * "Last page load 3 min ago", and who is on the site now while the last answer about it is fresh (Store.liveCount: an
 * answer older than Store.liveFor says nothing). One line that ages by itself; nothing else redraws for it.
 */
private struct SeenLine: View {
    @Environment(Store.self) private var store
    var appID: String
    var last: Date?

    var body: some View {
        TimelineView(.periodic(from: .now, by: 15)) { t in
            let live = store.liveCount(appID, now: t.date)
            HStack(spacing: 6) {
                Text("Last page load " + Format.ago(last, now: t.date)).foregroundStyle(Theme.ink3)
                if let live, live > 0 {
                    Text("·").foregroundStyle(Theme.ink3).accessibilityHidden(true)
                    Text(Format.plural(live, "visitor", "visitors") + " on the site now").fontWeight(.semibold).foregroundStyle(Theme.green)
                }
            }
            .font(.caption)
            .accessibilityElement(children: .combine)
        }
    }
}

/**
 * Problems in the totals that no list names, in words (never "no problems"): the plan shows the totals only, the plan's
 * problems a month were passed (pages.ts limitLock), or they came without a page.
 */
private struct UnlistedProblems: View {
    var stats: AppStats

    var body: some View {
        if let lock = stats.problemsLock {
            PlanLine(text: "The list of problems comes with " + (lock.plan ?? "a plan") + ".", url: lock.upgradeURL)
        } else if let limit = stats.problemsLimit {
            LimitLine(limit: limit)
        } else {
            Text(stats.withoutPageNote ?? (Format.plural(stats.problems, "problem", "problems") + " " + stats.range.inWords + ". This period's list does not name them."))
                .font(.subheadline).foregroundStyle(Theme.ink2)
                .panel()
        }
    }
}

/**
 * Past the plan's problems a month (Free: 5,000): the lists stop at a day and the problems found since are in the
 * totals only. The dashboard's banner in its words (pages.ts limitLock), with the way to the plan that lists them.
 */
private struct LimitLine: View {
    var limit: ProblemsLimit

    var body: some View {
        let plan = limit.plan ?? "a paid plan"
        let since = limit.from.map { " since " + $0.formatted(.dateTime.month(.abbreviated).day()) } ?? ""
        let trial = limit.trialDays.map { " \($0) days free, then " + (limit.price ?? "the monthly price") + ". Cancel any time." } ?? ""
        VStack(alignment: .leading, spacing: 8) {
            Text("Free lists up to " + Format.number(limit.limit) + " problems a month").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
            Text("This app found " + Format.number(limit.used) + " this month. The " + Format.number(limit.held) + " found" + since + " are in the totals, not the lists: their pages and fix prompts come with " + plan + "." + trial)
                .font(.subheadline).foregroundStyle(Theme.ink2)
            if let url = limit.upgradeURL {
                Link("See plans", destination: url).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.green)
            }
        }
        .panel()
    }
}

/** The dashboard's chart (pages.ts trend): problems per hour or day, stacked by kind, with the measured checks as their own slot. */
private struct ProblemsChart: View {
    var stats: AppStats

    private struct Bar: Identifiable {
        var id: String
        var date: Date
        /** a kind of Kinds.order, "other", or "checks" */
        var slot: String
        var count: Int
    }

    private static func name(_ slot: String) -> String {
        slot == "other" ? "Other" : slot == "checks" ? "Measured checks" : Kinds.type(slot).name
    }

    private static func color(_ slot: String) -> Color {
        slot == "checks" ? Theme.ink2 : Theme.kind(slot)
    }

    private var bars: [Bar] {
        stats.series.flatMap { p -> [Bar] in
            guard let date = p.date else { return [] }
            var out: [Bar] = []
            var named = 0
            for k in Kinds.order {
                let n = p.kinds[k] ?? 0
                named += n
                if n > 0 { out.append(Bar(id: p.bucket + "|" + k, date: date, slot: k, count: n)) }
            }
            // kinds the chart has no colour of its own for, and buckets the server sent without their kinds (a plan's
            // limit keeps how many, not which: dashboard.ts holdProblems)
            let rest = max(0, p.found - named)
            if rest > 0 { out.append(Bar(id: p.bucket + "|other", date: date, slot: "other", count: rest)) }
            // the measured checks: one more slot, never folded into a kind (pages.ts trend)
            if p.checks > 0 { out.append(Bar(id: p.bucket + "|checks", date: date, slot: "checks", count: p.checks)) }
            return out
        }
    }

    var body: some View {
        let bars = self.bars
        // hour buckets are UTC hours shown in the phone's time; day buckets are already the phone's calendar days
        // (SeriesPoint.date), so a day's bar sits on its own date, as on the dashboard
        let unit: Calendar.Component = stats.range == .day ? .hour : .day
        let slots = (Kinds.order + ["other", "checks"]).filter { s in bars.contains { $0.slot == s } }
        Chart(bars) { b in
            BarMark(x: .value("When", b.date, unit: unit), y: .value("Problems", b.count))
                .foregroundStyle(by: .value("Kind", Self.name(b.slot)))
        }
        .chartForegroundStyleScale(domain: slots.map { Self.name($0) }, range: slots.map { Self.color($0) })
        .chartLegend(position: .bottom, alignment: .leading, spacing: 8)
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { _ in
                AxisGridLine().foregroundStyle(Theme.rule)
                AxisValueLabel().foregroundStyle(Theme.ink3)
            }
        }
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 4)) { _ in
                AxisValueLabel(format: stats.range == .day ? .dateTime.hour() : .dateTime.month(.abbreviated).day()).foregroundStyle(Theme.ink3)
            }
        }
    }
}

/** One problem on one page (Issue): its kind, its page, how many times. */
struct IssueRow: View {
    var issue: Issue
    var open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 10) {
                Rectangle().fill(issue.source == .check ? Theme.ink2 : Theme.kind(issue.kind)).frame(width: 3, height: 34)
                VStack(alignment: .leading, spacing: 2) {
                    Text(Kinds.info(issue).name).font(.subheadline.weight(.medium)).foregroundStyle(Theme.ink).lineLimit(1)
                    Text(issue.route.isEmpty ? "On several pages" : issue.route).font(.caption.monospaced()).foregroundStyle(Theme.ink3).lineLimit(1).truncationMode(.middle)
                }
                Spacer(minLength: 8)
                Text(Format.number(issue.count)).font(.subheadline.weight(.semibold)).monospacedDigit().foregroundStyle(Theme.ink2)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
            }
            .padding(.vertical, 7)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Kinds.info(issue).name + ", " + (issue.route.isEmpty ? "on several pages" : issue.route) + ", " + Format.plural(issue.count, "time", "times"))
    }
}

/** One kind of problem (IssueKind): its name, the pages it happened on most, how many times in the period. */
struct IssueKindRow: View {
    var kind: IssueKind
    var open: () -> Void

    /** the first two pages, as the dashboard's "To fix" names them (pages.ts advisor) */
    private var pages: String {
        kind.pages.map(\.route).filter { !$0.isEmpty }.prefix(2).joined(separator: ", ")
    }

    var body: some View {
        let name = Kinds.info(kind).name
        Button(action: open) {
            HStack(spacing: 10) {
                Rectangle().fill(kind.source == .check ? Theme.ink2 : Theme.kind(kind.kind)).frame(width: 3, height: 34)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(name).font(.subheadline.weight(.medium)).foregroundStyle(Theme.ink).lineLimit(1)
                        if kind.source == .check {
                            Text("Measured check").font(.caption2.weight(.semibold)).foregroundStyle(Theme.ink3).lineLimit(1)
                        }
                    }
                    if !pages.isEmpty {
                        Text(pages).font(.caption.monospaced()).foregroundStyle(Theme.ink3).lineLimit(1).truncationMode(.middle)
                    }
                }
                Spacer(minLength: 8)
                Text(Format.number(kind.count)).font(.subheadline.weight(.semibold)).monospacedDigit().foregroundStyle(Theme.ink2)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
            }
            .padding(.vertical, 7)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(name + (kind.source == .check ? ", measured check" : "") + (pages.isEmpty ? "" : ", on " + pages) + ", " + Format.plural(kind.count, "time", "times"))
    }
}

/**
 * One problem: what it is, how often and where, and how it is usually fixed (the dashboard's own words). How it is
 * fixed is left out when the app's plan leaves it out (`locked.prompts`), as on the dashboard.
 */
struct IssueSheet: View {
    var issue: Issue
    var stats: AppStats?
    var appName: String
    /** the pages a kind happened on, the most first (IssueKind.pages); nil for one problem on one page (an Issue row) */
    var pages: [Issue]? = nil

    var body: some View {
        let info = Kinds.info(issue)
        let several = pages == nil && issue.route.isEmpty
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(issue.source == .check ? "Measured check" : issue.source == .possible ? "Possible problem" : "Found by GenClass").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3)
                    Text(info.name).font(.title2.weight(.bold)).foregroundStyle(Theme.ink)
                    Text(([Format.plural(issue.count, "time", "times")] + (stats.map { [$0.range.inWords] } ?? [])).joined(separator: " ") + (several ? ", on several pages" : "")).font(.subheadline).foregroundStyle(Theme.ink2)
                    if !issue.route.isEmpty {
                        Text(issue.route).font(.subheadline.monospaced()).foregroundStyle(Theme.ink).textSelection(.enabled)
                    }
                }
                if let pages, pages.count > 1 {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Where it happened").sectionLabel()
                        ForEach(pages.prefix(10)) { p in
                            HStack(alignment: .firstTextBaseline) {
                                Text(p.route.isEmpty ? "No page" : p.route).font(.subheadline.monospaced()).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                                Spacer(minLength: 8)
                                Text(Format.number(p.count)).font(.subheadline).monospacedDigit().foregroundStyle(Theme.ink2)
                            }
                            .accessibilityElement(children: .combine)
                        }
                        if pages.count > 10 {
                            Text("And " + Format.plural(pages.count - 10, "more page", "more pages") + " on the dashboard").font(.footnote).foregroundStyle(Theme.ink3)
                        }
                    }
                    .panel()
                }
                if !info.what.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("What it means").sectionLabel()
                        Text(info.what).font(.body).foregroundStyle(Theme.ink)
                    }
                    .panel()
                }
                if let lock = stats?.promptsLock {
                    // the plan has no fixes: the dashboard shows no "Fix:" line and no prompt (pages.ts FIXLOCK)
                    PlanLine(text: "How to fix it, with a prompt for your coding agent, comes with " + (lock.plan ?? "a paid plan") + ".", url: lock.upgradeURL)
                } else {
                    if !info.fix.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("How it is usually fixed").sectionLabel()
                            Text(info.fix).font(.body).foregroundStyle(Theme.ink)
                        }
                        .panel()
                    }
                    if let url = stats?.dashboardURL {
                        Link(destination: url) {
                            OpenRow(title: "Get the fix prompt", detail: "The dashboard has a prompt for your coding agent", symbol: "safari")
                        }
                        .panel()
                    }
                }
            }
            .padding(Theme.side)
            .padding(.top, 8)
        }
        .page()
    }
}

// ---------------------------------------------------------------------------------------------------- problems

/**
 * Every kind of problem of the period, the most frequent first, each with its pages (pages.ts cards), then the
 * possible ones. Whether there are problems is the totals' answer; what the lists leave out is said under them.
 */
private struct ProblemsPart: View {
    var stats: AppStats
    var open: (IssueKind) -> Void
    var openIssue: (Issue) -> Void

    var body: some View {
        let kinds = stats.issueKinds
        let possible = stats.possibleIssues
        if stats.waiting {
            Notice(title: Verdict.waitingForFirstLoad.title, text: Verdict.waitingForFirstLoad.detail)
        } else if stats.problems == 0, stats.errors == 0 {
            // from the totals: an empty list alone never says "no problems"
            Notice(title: "No problems " + stats.range.inWords, text: "GenClass watched " + Format.plural(stats.pageLoads, "page load", "page loads") + " and found nothing to report.")
        }
        if stats.problems > 0, kinds.isEmpty || stats.problemsLimit != nil {
            UnlistedProblems(stats: stats)
        }
        if !kinds.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text(Format.plural(kinds.count, "kind of problem", "kinds of problem") + ", the most frequent first").sectionLabel()
                ForEach(kinds) { k in
                    IssueKindRow(kind: k) { open(k) }
                    if k.id != kinds.last?.id { Divider().overlay(Theme.rule) }
                }
                if let note = stats.withoutPageNote {
                    Text(note).font(.caption).foregroundStyle(Theme.ink3).padding(.top, 6)
                }
            }
            .panel()
        }
        if stats.errors > 0 {
            // errors the app's own error tracking sent: a fact, never a model finding, so not among the kinds above
            Text(Format.plural(stats.errors, "error", "errors") + " " + stats.range.inWords + ", sent by the app's error tracking. Their messages and stack traces are on the dashboard.")
                .font(.subheadline).foregroundStyle(Theme.ink2)
                .panel()
        }
        if !possible.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text("Possible, not confirmed (\(possible.count))").sectionLabel()
                ForEach(possible) { i in
                    IssueRow(issue: i) { openIssue(i) }
                    if i.id != possible.last?.id { Divider().overlay(Theme.rule) }
                }
            }
            .panel()
        }
    }
}

// ---------------------------------------------------------------------------------------------------- visitors

/** A breakdown's key as people read it, in the dashboard's words (pages.ts nice). */
private enum BreakdownKey {
    static func nice(_ k: String) -> String {
        switch k {
        case "(direct)": return "Direct or unknown"
        case "(other)": return "Other"
        case "(unknown)": return "Unknown"
        default: return k
        }
    }

    /** A country: its flag and name for a two-letter code, else the key in words ("(unknown)" is "Unknown", no flag). */
    static func country(_ k: String) -> String {
        guard k.range(of: "^[A-Z]{2}$", options: .regularExpression) != nil else { return nice(k) }
        return Place.flag(k) + "  " + Place.name(k)
    }

    /** A device ("mobile" is "Mobile"), or the key in words. */
    static func device(_ k: String) -> String {
        k.hasPrefix("(") ? nice(k) : k.prefix(1).uppercased() + k.dropFirst()
    }
}

private struct VisitorsPart: View {
    var stats: AppStats

    var body: some View {
        if let lock = stats.analyticsLock {
            PlanLine(text: "Visitor analytics come with " + (lock.plan ?? "a plan") + ".", url: lock.upgradeURL)
        } else if !stats.analyticsOn {
            Notice(title: "No visits " + stats.range.inWords, text: "Visitor numbers appear here once the app has interaction analytics on and someone visits.")
        } else {
            let visits = stats.visits
            TileGrid {
                GridRow {
                    if stats.visitsNeedNewestRuntime {
                        StatTile(label: "Visits", value: "–", note: "Visits need the newest @genclass/runtime").tile()
                    } else {
                        StatTile(label: "Visits", value: Format.number(visits), note: visitsChange).tile()
                    }
                    StatTile(label: "Page views", value: Format.number(stats.pageViews), note: Format.change(now: stats.pageViews, before: stats.before("ix_views"), range: stats.range)).tile()
                }
                if visits > 0 {
                    // from the visits table, as the dashboard (pages.ts visits(): V.pages / V.sessions, share(V.bounces, V.sessions))
                    GridRow {
                        StatTile(label: "Pages per visit", value: stats.pagesPerVisit ?? "–").tile()
                        StatTile(label: "One-page visits", value: stats.onePageVisits ?? "–", note: "bounce rate").tile()
                    }
                }
            }
            list("Top pages", stats.list("ix_views"), mono: true)
            // the dashboard hides where visits come from and what they came on until the app sends visits
            if visits > 0 {
                list("Where visitors come from", stats.list("ix_ref"), name: BreakdownKey.nice)
                list("Countries", stats.list("ix_country"), name: BreakdownKey.country)
                list("Devices", stats.list("ix_device"), name: BreakdownKey.device)
                list("Browsers", stats.list("ix_browser"), name: BreakdownKey.nice)
            }
            ForEach(stats.funnels) { f in FunnelPanel(funnel: f) }
            list("Most clicked", stats.list("ix_click"), mono: true, name: element)
            list("Rage clicks", stats.list("ix_rage"), mono: true, tint: Theme.red, name: element)
            list("Clicks with no response", stats.list("ix_dead"), mono: true, name: element)
            if visits > 0 {
                list("Where visits start", stats.visitsEntry, mono: true)
                list("Where visits end", stats.visitsExit, mono: true)
            }
        }
    }

    /** The visits' change, only against a period that had some (pages.ts visits(): `pv ? delta(...) : ""`). */
    private var visitsChange: String? {
        guard let before = stats.before("ix_sessions"), before > 0 else { return nil }
        let now = stats.total("ix_sessions")
        return Format.change(now: now > 0 ? now : stats.visits, before: before, range: stats.range)
    }

    /** "page TAB element" as one line: the element, on its page. */
    private func element(_ key: String) -> String {
        let parts = key.split(separator: "\t", maxSplits: 1)
        return parts.count == 2 ? "\(parts[1])  on \(parts[0])" : key
    }

    @ViewBuilder
    private func list(_ title: String, _ rows: [KeyCount], mono: Bool = false, tint: Color = Theme.bar, name: (String) -> String = { $0 }) -> some View {
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                Text(title).sectionLabel()
                BarList(rows: rows.map { BarList.Row(id: $0.key, title: name($0.key), count: $0.count, tint: tint) }, mono: mono)
            }
            .panel()
        }
    }
}

private struct FunnelPanel: View {
    var funnel: Funnel

    var body: some View {
        let first = max(1, funnel.counts.first ?? 1)
        VStack(alignment: .leading, spacing: 10) {
            Text("Funnel: " + funnel.name).sectionLabel()
            ForEach(Array(funnel.steps.enumerated()), id: \.offset) { i, step in
                let n = funnel.counts.indices.contains(i) ? funnel.counts[i] : 0
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text(step).font(.subheadline.monospaced()).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                        Spacer(minLength: 8)
                        Text(Format.number(n)).font(.subheadline.weight(.medium)).monospacedDigit().foregroundStyle(Theme.ink2)
                        Text(Format.percent(n, of: first)).font(.caption).monospacedDigit().foregroundStyle(Theme.ink3).frame(minWidth: 44, alignment: .trailing)
                    }
                    GeometryReader { g in
                        ZStack(alignment: .leading) {
                            Rectangle().fill(Theme.rule)
                            // a step counted above the first (or a first of none) fills its row and no more, as the
                            // dashboard's bar does inside its box (pages.ts funnels: 100 * n / first %)
                            Rectangle().fill(Theme.green).frame(width: max(2, g.size.width * min(1, CGFloat(n) / CGFloat(first))))
                        }
                    }
                    .frame(height: 6)
                    .clipShape(Capsule())
                }
            }
        }
        .panel()
    }
}

// ------------------------------------------------------------------------------------------------------ visits

private struct VisitsPart: View {
    @Environment(Store.self) private var store
    @Environment(Session.self) private var session
    var appID: String

    var body: some View {
        Group {
            if session.isSample {
                Notice(title: "Recorded visits", text: "With your own app, each visit shows here as a story: the pages, the clicks and what went wrong. Sign in to see yours.")
            } else if let list = store.visits[appID] {
                if list.visits.isEmpty {
                    Notice(title: "No recorded visits yet", text: "Visits appear here once Live Watch is on for this app and someone visits.")
                } else {
                    // drawn again once when the answer stops being "now" (Store.liveFor), never on a ticking timer
                    LiveClock(until: store.liveUntil(appID)) { now in
                        // "now" only while the last answer is fresh and the last ask did not fail
                        let fresh = store.livePollError(appID) == nil && Store.isLive(store.visitsAt[appID], now: now)
                        let shown = Array(list.visits.prefix(60))
                        VStack(alignment: .leading, spacing: 4) {
                            Text("Visits, newest first").sectionLabel()
                            ForEach(shown) { v in
                                NavigationLink(value: Route.visit(app: appID, rec: v.rec)) { VisitRow(visit: v, live: fresh && (list.live?.contains(v.rec) ?? false)) }
                                    .buttonStyle(.plain)
                                if v.id != shown.last?.id { Divider().overlay(Theme.rule) }
                            }
                        }
                        .panel()
                    }
                    if let limit = list.limit {
                        Text("\(Format.number(list.used)) of \(Format.number(limit)) recordings this month").font(.caption).foregroundStyle(Theme.ink3)
                    }
                }
            } else if let e = store.visitsErrors[appID] {
                AppUnavailable(title: "Could not load the visits", error: e) { Task { await store.loadVisits(appID) } }
            } else {
                LoadingRows(count: 3)
            }
        }
        .task { await store.loadVisits(appID) }
    }
}

// ------------------------------------------------------------------------------------------------------- speed

private struct SpeedPart: View {
    @Environment(Store.self) private var store
    @Environment(Session.self) private var session
    @Environment(\.scenePhase) private var phase
    @Environment(\.tabInFront) private var inFront
    var appID: String
    /** asking again for the visits the last answer had not read yet */
    @State private var reading = false

    /** rounds of asking again for unread visits, as the dashboard bounds its own (heat-ui.ts readMore) */
    private static let rounds = 8

    var body: some View {
        Group {
            if session.isSample {
                Notice(title: "Page speed", text: "With your own app, each page shows how fast it paints for real visitors and what slows it down. Sign in to see yours.")
            } else if let heat = store.heats[appID] {
                if heat.pages.isEmpty {
                    Notice(title: "No page timings yet", text: "Timings appear once recorded visits have been read. " + readLine(heat))
                } else {
                    if !heat.findings.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("What to fix").sectionLabel()
                            ForEach(heat.findings) { f in
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(f.shortTitle).font(.subheadline.weight(.medium)).foregroundStyle(f.poor ? Theme.red : Theme.ink)
                                    if let r = f.route { Text(r).font(.caption.monospaced()).foregroundStyle(Theme.ink3) }
                                    ForEach(Array(f.detail.prefix(2).enumerated()), id: \.offset) { _, d in
                                        Text(d).font(.footnote).foregroundStyle(Theme.ink2)
                                    }
                                }
                                if f.id != heat.findings.last?.id { Divider().overlay(Theme.rule) }
                            }
                        }
                        .panel()
                    }
                    let shown = Array(heat.pages.prefix(40))
                    VStack(alignment: .leading, spacing: 10) {
                        Text(heat.days == 1 ? "Pages, last 24 hours" : "Pages, last \(heat.days) days").sectionLabel()
                        ForEach(shown) { p in
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(p.route).font(.subheadline.monospaced()).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                                    Spacer(minLength: 8)
                                    Text(Format.plural(p.views, "view", "views")).font(.caption).foregroundStyle(Theme.ink3)
                                }
                                HStack(spacing: 14) {
                                    paint("First paint", p.fcp)
                                    paint("Largest paint", p.lcp)
                                    paint("Server", p.ttfb)
                                }
                                if p.rage + p.dead > 0 {
                                    Text([p.rage > 0 ? Format.plural(p.rage, "rage click", "rage clicks") : nil, p.dead > 0 ? Format.plural(p.dead, "click with no response", "clicks with no response") : nil].compactMap { $0 }.joined(separator: ", "))
                                        .font(.caption).foregroundStyle(Theme.ink2)
                                }
                            }
                            if p.id != shown.last?.id { Divider().overlay(Theme.rule) }
                        }
                    }
                    .panel()
                    Text(readLine(heat)).font(.caption).foregroundStyle(Theme.ink3).frame(maxWidth: .infinity, alignment: .leading)
                }
            } else if let e = store.heatErrors[appID] {
                AppUnavailable(title: "Could not load the page timings", error: e) { Task { await store.loadHeat(appID, force: true) } }
            } else {
                LoadingRows(count: 3)
            }
        }
        // only while this tab is in front and the app is open; an answer that left visits unread is asked for again
        // (each time the part shows, and in a few rounds now), never kept as the last word
        .task(id: inFront && phase == .active) {
            guard inFront, phase == .active else { return }
            await store.loadHeat(appID, force: Self.left(store.heats[appID]) > 0)
            await readRest()
        }
    }

    private static func left(_ h: Heat?) -> Int {
        guard let h else { return 0 }
        return h.pending + h.behind
    }

    /** While visits are left unread, ask again; stop after `rounds`, or when two asks in a row read nothing more. */
    private func readRest() async {
        var stuck = 0
        defer { reading = false }
        for _ in 0 ..< Self.rounds {
            let before = Self.left(store.heats[appID])
            guard before > 0, store.heatErrors[appID] == nil, !Task.isCancelled else { return }
            if !reading { reading = true }
            await store.loadHeat(appID, force: true)
            if Self.left(store.heats[appID]) >= before {
                stuck += 1
                if stuck > 1 { return }
            } else {
                stuck = 0
            }
        }
    }

    /** "120 visits read. Reading 40 more in the background." (heat-ui.ts renderTop and sayMore) */
    private func readLine(_ h: Heat) -> String {
        var s = Format.plural(h.visitsRead, "visit", "visits") + " read."
        if h.pending > 0 {
            s += reading ? " Reading " + Format.number(h.pending) + " more in the background." : " " + Format.number(h.pending) + " more not read yet."
        } else if h.visitsTotal > h.visitsRead {
            s += " The newest " + Format.number(h.visitsRead) + " of " + Format.number(h.visitsTotal) + "."
        }
        return s
    }

    /**
     * One timing, coloured by its rating: poor in red, good in green, needs improvement in plain ink (amber is only
     * ever a status word's colour, Theme.swift), no data in ink3.
     */
    @ViewBuilder
    private func paint(_ label: String, _ m: PaintMetric?) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(label).font(.caption2).foregroundStyle(Theme.ink3)
            Text(m.map { Format.paint(ms: $0.p75) } ?? "no data")
                .font(.footnote.weight(.semibold)).monospacedDigit()
                .foregroundStyle(m?.rating == "poor" ? Theme.red : m?.rating == "good" ? Theme.green : m == nil ? Theme.ink3 : Theme.ink)
        }
    }
}

// ------------------------------------------------------------------------------------------------------- agent

private struct AgentPart: View {
    var stats: AppStats

    var body: some View {
        if stats.agent.any {
            VStack(alignment: .leading, spacing: 12) {
                Text("What your coding agent did with the findings").sectionLabel()
                // two a row, so a word like "Reproduced" fits on a narrow phone
                Grid(alignment: .topLeading, horizontalSpacing: 10, verticalSpacing: 12) {
                    GridRow {
                        StatTile(label: "Found", value: Format.number(stats.agent.found))
                        StatTile(label: "Reproduced", value: Format.number(stats.agent.reproduced))
                    }
                    GridRow {
                        StatTile(label: "Fixed", value: Format.number(stats.agent.fixed), tint: Theme.green)
                        StatTile(label: "Open", value: Format.number(stats.agent.open))
                    }
                }
                if let last = stats.agent.last {
                    Text("Last report " + Format.ago(last)).font(.caption).foregroundStyle(Theme.ink3)
                }
            }
            .panel()
        } else {
            Notice(title: "No agent reports yet", text: "When your coding agent works on a finding through the GenClass MCP server, what it reproduced and fixed shows here.")
        }
    }
}
