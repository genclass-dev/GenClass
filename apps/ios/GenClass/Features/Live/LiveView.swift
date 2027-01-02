// Live: who is on the current app's site right now, and what each of them is doing. The app asks genclass.dev every
// few seconds while this tab is in front (GET /api/cli/watch), so a visitor appears within moments of arriving; opening
// one shows the visit as it happens, a line per thing they do.
//
// Invariants:
// - One app: the current app (Store.currentApp), the same as Overview's. Its name at the top switches it (AppSwitcher)
//   for every tab at once. Nothing here counts visitors across apps.
// - It asks only while this tab is in front and the app is open. Nothing is asked in the background, and it stops on
//   an answer that asking again cannot change (APIError.isFinal) until a pull or the next time the tab shows.
// - "Now" is said only while the asking works and its last answer is fresh (Store.liveFor): when the last ask failed,
//   or the answer is older than that, the list stays (views stay still) without the Live label and with its time;
//   after a failed ask one line says since when it is not updated and why.
// - Without a current app it says why in the words every tab uses (NoCurrentApp), and a pull asks for the apps again.
// - It shows what the dashboard's Live Watch lets this account see, under the app's plan: an app whose plan has no
//   Live Watch shows its recorded visits and the server's own line about the plan; an app past the apps its plan
//   covers says that.
// - A visitor is a device, a place and what they did. The recorder masks what they type before it leaves their
//   browser; nothing here could show it.

import SwiftUI

struct LiveView: View {
    @Environment(Store.self) private var store
    @Environment(Session.self) private var session
    @Environment(\.scenePhase) private var phase
    /** this tab is the one in front */
    var active: Bool

    /** how often the list is asked for while the tab is in front */
    private static let every: Duration = .seconds(5)

    var body: some View {
        let current = store.currentApp?.id
        ScrollView {
            VStack(spacing: Theme.gap) {
                if session.isSample {
                    Notice(title: "Watch your site live", text: "With your own app, this tab shows who is on your site right now and what each visitor is doing, as it happens.", action: "Sign in") { session.leaveSample() }
                } else if let current {
                    LiveBody(appID: current)
                } else {
                    // the list of apps could not load, is on its way, or is empty: the same words on every tab
                    NoCurrentApp(then: "Its visitors show here live once it is set up.")
                }
            }
            .padding(.horizontal, Theme.side)
            .padding(.vertical, 12)
        }
        .page()
        .navigationTitle("Live")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                if store.currentApp != nil { AppSwitcher() } else { Text("Live").font(.headline).foregroundStyle(Theme.ink) }
            }
        }
        .refreshable { [store] in
            // without an app, a pull asks for the list of apps again
            if let current { await store.loadVisits(current) } else { await store.refresh() }
        }
        // `stopped` is part of the key: a pull whose answer clears a final error starts the asking again
        .task(id: PollKey(app: current, on: active && phase == .active && !session.isSample, stopped: current.map { store.visitsErrors[$0]?.isFinal == true } ?? false)) {
            guard active, phase == .active, !session.isSample, let current, store.visitsErrors[current]?.isFinal != true else { return }
            while !Task.isCancelled {
                await store.loadVisits(current)
                // an answer that asking again cannot change (the app past its plan, gone): a pull asks again
                if store.visitsErrors[current]?.isFinal == true { return }
                try? await Task.sleep(for: Self.every)
            }
        }
    }

    private struct PollKey: Equatable {
        var app: String?
        var on: Bool
        /** the last ask had an answer that asking again cannot change: no asking until a pull clears it */
        var stopped: Bool
    }
}

private struct LiveBody: View {
    @Environment(Store.self) private var store
    var appID: String

    var body: some View {
        // drawn again once when the last answer stops being "now" (Store.liveFor), never on a ticking timer
        LiveClock(until: store.liveUntil(appID)) { now in
            content(now)
        }
    }

    @ViewBuilder
    private func content(_ now: Date) -> some View {
        if let list = store.visits[appID] {
            // the last ask failed: what is shown is from before it, never "now"
            let failed = store.livePollError(appID)
            // "now" only while the last answer is fresh and its ask did not fail (an ask still on its way after the
            // tab came back, or one that hangs, leaves the list as it was at its time)
            let fresh = failed == nil && Store.isLive(store.visitsAt[appID], now: now)
            let since: String? = store.visitsAt[appID].map { $0.formatted(date: .omitted, time: .shortened) }
            let at: String = since.map { " at " + $0 } ?? ""
            let live = list.liveVisits
            let noun = live.count == 1 ? "visitor on your site" : "visitors on your site"
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(list.live == nil ? "–" : Format.number(live.count))
                        .font(.system(size: 56, weight: .bold)).monospacedDigit()
                        .foregroundStyle(live.isEmpty || !fresh ? Theme.ink : Theme.green)
                        .contentTransition(.numericText())
                        .animation(.snappy, value: live.count)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(noun + (fresh ? " now" : at))
                            .font(.subheadline.weight(.medium)).foregroundStyle(Theme.ink)
                        if list.live != nil, fresh {
                            HStack(spacing: 5) {
                                Image(systemName: "dot.radiowaves.left.and.right").accessibilityHidden(true)
                                Text("Live")
                            }
                            .font(.caption.weight(.semibold)).foregroundStyle(Theme.green)
                        }
                    }
                }
                if let failed {
                    Text("Not updated" + (since.map { " since " + $0 } ?? "") + ". " + failed.line)
                        .font(.footnote).foregroundStyle(Theme.ink2)
                }
            }
            .panel(padding: 16)

            if list.live == nil {
                PlanLine(text: "Live Watch comes with " + (list.upgradePlan ?? "a paid plan") + "." + (list.visits.isEmpty ? "" : " Your recorded visits are below."), url: list.upgradeURL)
            } else if live.isEmpty {
                if fresh {
                    Text("Nobody is on the site this minute. This list fills in as visitors arrive.").font(.subheadline).foregroundStyle(Theme.ink2).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 2)
                }
            } else {
                rows(fresh ? "On the site now" : "On the site" + at, live, live: fresh)
            }
            let earlier = list.visits.filter { v in !(list.live ?? []).contains(v.rec) }
            if !earlier.isEmpty { rows("Earlier visits", Array(earlier.prefix(30)), live: false) }
            if list.visits.isEmpty, list.live != nil {
                Text("No visit has been recorded yet. Live Watch starts with the first visitor after it is turned on for this app.").font(.footnote).foregroundStyle(Theme.ink3).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 2)
            }
        } else if let e = store.visitsErrors[appID] {
            AppUnavailable(title: "Could not load the live view", error: e) { Task { await store.loadVisits(appID) } }
        } else {
            LoadingRows(count: 3)
        }
    }

    private func rows(_ title: String, _ list: [Visit], live: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).sectionLabel()
            ForEach(list) { v in
                NavigationLink(value: Route.visit(app: appID, rec: v.rec)) { VisitRow(visit: v, live: live) }
                    .buttonStyle(.plain)
                if v.id != list.last?.id { Divider().overlay(Theme.rule) }
            }
        }
        .panel()
        .animation(.easeInOut(duration: 0.25), value: list.map(\.rec))
    }
}

/** One visit in a list: where from, on what, for how long, and whether something went wrong. */
struct VisitRow: View {
    var visit: Visit
    var live: Bool

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: visit.device == "mobile" ? "iphone" : visit.device == "tablet" ? "ipad" : "desktopcomputer")
                .font(.title3).foregroundStyle(live ? Theme.green : Theme.ink2).frame(width: 30)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    if let c = visit.country { Text(Place.flag(c)) }
                    Text(visit.place ?? "Somewhere").font(.subheadline.weight(.medium)).foregroundStyle(Theme.ink).lineLimit(1)
                }
                Text(visit.entry ?? "/").font(.caption.monospaced()).foregroundStyle(Theme.ink3).lineLimit(1).truncationMode(.middle)
                Text([Format.length(ms: visit.durationMs), Format.plural(visit.pages, "page", "pages"), Format.plural(visit.clicks, "click", "clicks")].joined(separator: " · "))
                    .font(.caption).foregroundStyle(Theme.ink3)
            }
            Spacer(minLength: 6)
            VStack(alignment: .trailing, spacing: 3) {
                Text(live ? "now" : Format.ago(visit.started)).font(.caption).foregroundStyle(live ? Theme.green : Theme.ink3)
                if visit.flags > 0 {
                    Text(Format.plural(visit.flags, "problem", "problems")).font(.caption.weight(.semibold)).foregroundStyle(Theme.red)
                }
            }
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
        }
        .padding(.vertical, 7)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}
