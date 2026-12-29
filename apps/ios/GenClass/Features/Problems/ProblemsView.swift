// The current app's problems (Store.currentApp; the owner, 2026-12-04: the phone is about one app at a time): every
// kind of problem in the period, the most frequent first, each with the pages it happened on, what it means and how it
// is usually fixed. The same list as the dashboard's "Problems found" (telemetry-worker/src/pages.ts problemList,
// whereFor), then its possible issues and its errors.
//
// Invariants:
// - One app: AppSwitcher at the top changes it for every tab. Nothing here adds anything up across apps.
// - Whether there are problems is decided from the totals (found + measured checks, pages.ts problemsOf), never from
//   the lists: a list can be empty while the totals are not (problems that came without a page, a plan's monthly
//   limit), and then the screen says why, never "No problems".
// - Every number is the server's: a kind's count is detect_diagnosis or check_kind, a page's is the per-page list.
// - How to fix a kind is left out when the app's plan leaves it out (`locked.prompts`), as the dashboard does
//   (pages.ts FIXLOCK): what it means is shown instead, with the plan that has the fix.
// - An app that has sent nothing yet has no status word: it waits for its first page load, in plain ink.
// - Older numbers stay on screen when a refresh fails, with one line saying so (views stay still).

import SwiftUI

struct ProblemsView: View {
    @Environment(Store.self) private var store
    @Environment(Session.self) private var session

    var body: some View {
        @Bindable var store = store
        let current = store.currentApp
        let range = store.range
        ScrollView {
            VStack(spacing: Theme.gap) {
                if session.isSample { SampleBanner() }
                if let current {
                    if let stats = store.currentStats {
                        AppProblems(stats: stats, promptsLock: stats.promptsLock)
                        if let e = store.currentStatsError ?? store.overviewError {
                            Text(notUpdated(e)).font(.footnote).foregroundStyle(Theme.ink2).frame(maxWidth: .infinity, alignment: .leading)
                        }
                        if let url = stats.dashboardURL ?? current.dashboardURL {
                            Link(destination: url) {
                                OpenRow(title: "Open the full dashboard", detail: "On \(session.siteName), in your browser", symbol: "safari")
                            }
                            .panel()
                            .padding(.top, 6)
                        }
                    } else if let e = store.currentStatsError {
                        // the Overview's own words for the same failure: a lock with its plan, a gone app, or Try again
                        AppUnavailable(title: "Could not load this app's problems", error: e) {
                            Task { await store.loadStats(current.id, range, force: true) }
                        }
                    } else {
                        LoadingRows()
                    }
                } else {
                    NoCurrentApp(then: "Its problems show here once it sends its first page load.")
                }
            }
            .padding(.horizontal, Theme.side)
            .padding(.vertical, 12)
        }
        .page()
        .navigationTitle("Problems")
        .toolbar {
            ToolbarItem(placement: .principal) { AppSwitcher() }
            ToolbarItem(placement: .topBarTrailing) { RangeMenu(range: $store.range) }
        }
        .refreshable { await store.refresh() }
        // the current app's numbers for the period, when another tab has not asked for them yet (a new pick, a new
        // period): the loader skips numbers already in and waits for a load already running
        .task(id: (current?.id ?? "") + "|" + range.rawValue) {
            if let id = current?.id { await store.loadStats(id, range) }
        }
    }

    /** "Updated 2 hours ago. No connection to GenClass. ...": older numbers on screen, and why they are not newer. */
    private func notUpdated(_ e: APIError) -> String {
        (store.lastRefresh.map { "Updated " + Format.ago($0) + ". " } ?? "Not updated. ") + e.line
    }
}

/** One app's problems for the period, from its numbers. */
private struct AppProblems: View {
    var stats: AppStats
    /** the app's plan leaves out how to fix each problem (`locked.prompts`) */
    var promptsLock: PlanLock?

    var body: some View {
        let v = Verdict(stats)
        let kinds = stats.issueKinds
        if v.waiting {
            Notice(title: v.title, text: "Its problems show here once the app sends its first page load.")
        } else if v.level == .ok {
            Notice(title: "No problems " + stats.range.inWords, text: watched)
            if stats.demo { simulated }
            possible
        } else {
            VStack(alignment: .leading, spacing: 4) {
                StatusWord(verdict: v, font: .title3.weight(.bold))
                Text(v.detail).font(.subheadline).foregroundStyle(Theme.ink2)
                if stats.demo { simulated.padding(.top, 2) }
            }
            .panel(padding: 16)

            if let lock = stats.problemsLock, kinds.isEmpty {
                // the plan has no problem lists (pages.ts proLock): the totals above, and the plan that has the rest
                PlanLine(text: "Every problem, the pages it happens on and how to fix it come with " + (lock.plan ?? "a paid plan") + ".", url: lock.upgradeURL)
            } else {
                if let limit = stats.problemsLimit { LimitPanel(limit: limit) }
                if let lock = promptsLock, !kinds.isEmpty {
                    PlanLine(text: "How to fix each one, with a prompt for your coding agent, comes with " + (lock.plan ?? "a paid plan") + ".", url: lock.upgradeURL)
                }
                if !kinds.isEmpty {
                    // what looks wrong but stops nobody comes last, under its own name
                    let cosmetic = kinds.filter { $0.impact == .cosmetic }
                    if cosmetic.count < kinds.count {
                        Text("Problems found").sectionLabel().padding(.top, 6)
                        ForEach(kinds.filter { $0.impact != .cosmetic }) { k in KindCard(kind: k, advice: true, fix: promptsLock == nil) }
                    }
                    if !cosmetic.isEmpty {
                        HStack(alignment: .firstTextBaseline) {
                            Text("Cosmetic issues").sectionLabel()
                            Text("How pages look").font(.footnote).foregroundStyle(Theme.ink3)
                        }
                        .padding(.top, 6)
                        ForEach(cosmetic) { k in KindCard(kind: k, advice: true, fix: promptsLock == nil) }
                    }
                    if let note = stats.withoutPageNote {
                        Text(note).font(.footnote).foregroundStyle(Theme.ink3).frame(maxWidth: .infinity, alignment: .leading)
                    }
                } else if stats.problems > 0 {
                    // counted in the totals, listed nowhere: say how many and why, never "No problems"
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Problems found").sectionLabel()
                        Text(unlisted).font(.subheadline).foregroundStyle(Theme.ink2)
                    }
                    .panel()
                } else if stats.errors > 0 {
                    // only errors the app reported: GenClass itself found nothing
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Problems found").sectionLabel()
                        Text("None " + stats.range.inWords + ".").font(.subheadline).foregroundStyle(Theme.ink2)
                    }
                    .panel()
                }
                if stats.recorded > 0 { RecordedLine(stats: stats) }
                possible
            }

            if stats.errors > 0 {
                // errors the app reported itself (its Sentry SDK): a fact, not a problem GenClass found (pages.ts errorCards)
                VStack(alignment: .leading, spacing: 6) {
                    Text("Errors").sectionLabel()
                    Text(errorsLine).font(.subheadline).foregroundStyle(Theme.ink2)
                }
                .panel()
            }
        }
    }

    /** "GenClass watched 1,204 page loads and found nothing to report.", or that no page loaded in the period. */
    private var watched: String {
        stats.pageLoads > 0
            ? "GenClass watched \(Format.plural(stats.pageLoads, "page load", "page loads")) and found nothing to report."
            : "No page loads \(stats.range.inWords)."
    }

    /** Problems in the totals with no kind listed: how many, and why the list has none of them. */
    private var unlisted: String {
        let why: String = stats.withoutPageNote ?? (stats.problemsLimit != nil ? "They are past the plan's list for this month." : "Their kinds are not listed for this period.")
        return "\(Format.plural(stats.problems, "problem", "problems")) \(stats.range.inWords). \(why)"
    }

    private var errorsLine: String {
        "\(Format.plural(stats.errors, "error", "errors")) \(stats.range.inWords), reported by the app itself. Each one's message and stack trace are on the dashboard."
    }

    private var simulated: some View {
        Text("Simulated data").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
    }

    /** The lower-confidence findings, by kind with their pages (pages.ts possibleCards): never counted as problems. */
    @ViewBuilder
    private var possible: some View {
        let byKind = Dictionary(grouping: stats.possibleIssues, by: \.kind)
        let kinds = stats.list("possible_diagnosis").filter { $0.key != "expected" && $0.count > 0 }.map { k in
            IssueKind(kind: k.key, source: .possible, count: k.count, pages: byKind[k.key] ?? [])
        }
        if !kinds.isEmpty {
            HStack(alignment: .firstTextBaseline) {
                Text("Possible issues").sectionLabel()
                Text("Lower confidence").font(.footnote).foregroundStyle(Theme.ink3)
            }
            .padding(.top, 6)
            ForEach(kinds) { k in KindCard(kind: k, advice: false, fix: false) }
        }
    }
}

/**
 * One kind of problem: its name, how many times, the pages it happened on (the four with the most, as the dashboard
 * lists them), what it means and how it is usually fixed (Kinds: the dashboard's own words).
 */
private struct KindCard: View {
    var kind: IssueKind
    /** say what it means (and how it is fixed, when `fix`) */
    var advice: Bool
    var fix: Bool

    var body: some View {
        let info = Kinds.info(kind)
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 10) {
                // a measured check's key is ink2, as in the Overview's rows and its chart (pages.ts: the checks' slot)
                Rectangle().fill(kind.source == .check ? Theme.ink2 : Theme.kind(kind.kind)).frame(width: 3, height: 30)
                VStack(alignment: .leading, spacing: 1) {
                    Text(info.name).font(.headline).foregroundStyle(Theme.ink)
                    if kind.source == .check {
                        Text("Measured check").font(.caption).foregroundStyle(Theme.ink3)
                    }
                }
                Spacer(minLength: 8)
                Text(Format.number(kind.count)).font(.headline).monospacedDigit().foregroundStyle(Theme.ink2)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(info.name + (kind.source == .check ? ", measured check" : "") + ", " + Format.plural(kind.count, "time", "times"))

            if !kind.pages.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(kind.pages.prefix(4))) { p in
                        HStack(alignment: .firstTextBaseline) {
                            Text(p.route.isEmpty ? "Page not known" : p.route).font(.caption.monospaced()).foregroundStyle(Theme.ink2).lineLimit(1).truncationMode(.middle)
                            Spacer(minLength: 8)
                            Text(Format.number(p.count)).font(.caption).monospacedDigit().foregroundStyle(Theme.ink3)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
            if advice, !info.what.isEmpty {
                part("What it means", info.what)
            }
            if advice, fix, !info.fix.isEmpty {
                part("How it is usually fixed", info.fix)
            }
        }
        .panel()
    }

    private func part(_ label: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
            Text(text).font(.subheadline).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

/**
 * Past the plan's problems a month (dashboard.ts holdProblems, `locked.limit`): the lists stop at a day and the rest are
 * in the totals only. The dashboard's own banner (pages.ts limitLock), so an empty or short list never reads as all.
 */
private struct LimitPanel: View {
    var limit: ProblemsLimit

    var body: some View {
        let plan: String = limit.plan ?? "a paid plan"
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
            Text(message(plan)).font(.subheadline).foregroundStyle(Theme.ink2)
            if let url = limit.upgradeURL {
                Link(destination: url) {
                    Text(limit.trialDays.map { "Start your \($0)-day free trial" } ?? "Upgrade to \(plan)")
                }
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.green)
            }
        }
        .panel()
    }

    private var title: String { "Free lists up to \(Format.number(limit.limit)) problems a month" }

    /** pages.ts limitLock's message, word for word; the day is the list's last UTC day as that calendar day */
    private func message(_ plan: String) -> String {
        let since: String = limit.from.map { " since " + $0.formatted(.dateTime.month(.abbreviated).day()) } ?? ""
        let trial: String = limit.trialDays.map { " \($0) days free, then \(limit.price ?? "the monthly price"). Cancel any time." } ?? ""
        return "This app found \(Format.number(limit.used)) this month. The \(Format.number(limit.held)) found\(since) are in the totals, not the lists: their pages and fix prompts come with \(plan).\(trial)"
    }
}
