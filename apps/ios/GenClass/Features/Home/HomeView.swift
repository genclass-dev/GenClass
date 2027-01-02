// The overview: the current app's own dashboard (the owner, 2026-12-04: "the overview should be about the one app").
// Its name at the top (AppSwitcher, a menu of the account's apps when there is more than one), then what its dashboard
// shows: its status word, page loads, problems, fixed live, what needs attention first, its chart and its parts, for
// the chosen period (AppDashboard).
//
// Invariants:
// - One app, the current app (Store.currentApp: the one picked, else the most used). Nothing here counts, adds up or
//   compares apps; picking another app at the top changes Overview, Live, Cluks and Problems together.
// - The numbers are the server's for that app and period (GET /api/cli/app), as its dashboard shows them; the sample
//   is one app, labelled simulated.
// - Views stay still: a refresh that fails keeps the numbers on screen and adds one line that says so; only the
//   "Updated" and "Last page load" lines change with the time. A new period or a pull refreshes; nothing else does
//   on its own.
// - Without a current app it says why in the words every tab uses (NoCurrentApp): the apps could not load, they are
//   on their way, or there is none yet.

import SwiftUI

struct HomeView: View {
    @Environment(Store.self) private var store
    @Environment(Session.self) private var session

    var body: some View {
        Group {
            if let app = store.currentApp {
                AppDashboard(appID: app.id, range: store.range, refresh: { [store] in await store.refresh() }) {
                    if session.isSample { SampleBanner() }
                    RefreshFailed()
                } bottom: {
                    UpdatedLine()
                }
                // another app is another page: its part, its sheet and its scroll start over
                .id(app.id)
            } else {
                ScrollView {
                    VStack(spacing: Theme.gap) {
                        if session.isSample { SampleBanner() }
                        // the list of apps could not load, is on its way, or is empty: the same words on every tab
                        NoCurrentApp(then: "It shows up here as soon as it sends its first page load.")
                    }
                    .padding(.horizontal, Theme.side)
                    .padding(.vertical, 12)
                }
                .page()
                .refreshable { [store] in await store.refresh() }
            }
        }
        .navigationTitle(store.currentApp?.name ?? "Overview")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                if store.currentApp != nil { AppSwitcher() } else { Text("Overview").font(.headline).foregroundStyle(Theme.ink) }
            }
            ToolbarItem(placement: .topBarTrailing) {
                RangeMenu(range: Binding(get: { store.range }, set: { store.range = $0 }))
            }
        }
        .onChange(of: store.range) { _, _ in
            Task { await store.refresh() }
        }
    }
}

/**
 * One line while the numbers on screen are older than the last ask: the refresh failed (the apps, or the current app's
 * numbers for the period). The numbers stay; this says so, in Theme.ink2.
 */
private struct RefreshFailed: View {
    @Environment(Store.self) private var store

    var body: some View {
        // without numbers the page itself says why (AppUnavailable, or its loading rows while it asks again); with
        // them, this line does, so one failure is never said twice
        if store.currentStats != nil, let e = store.currentStatsError ?? store.overviewError, !e.line.isEmpty {
            Text("Could not refresh. " + e.line)
                .font(.footnote).foregroundStyle(Theme.ink2)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/** "Updated 3 min ago": when the numbers on screen were loaded, the disk copy's time after a launch (Store.lastRefresh). */
private struct UpdatedLine: View {
    @Environment(Store.self) private var store

    var body: some View {
        if let at = store.lastRefresh {
            TimelineView(.periodic(from: .now, by: 30)) { t in
                Text("Updated " + Format.ago(at, now: t.date)).font(.caption).foregroundStyle(Theme.ink3).padding(.top, 4)
            }
        }
    }
}

struct RangeMenu: View {
    @Binding var range: StatsRange

    var body: some View {
        Menu {
            Picker("Period", selection: $range) {
                ForEach(StatsRange.allCases) { r in Text("Last " + r.short).tag(r) }
            }
        } label: {
            HStack(spacing: 4) {
                Text(range.short).font(.subheadline.weight(.semibold))
                Image(systemName: "chevron.down").font(.caption2.weight(.bold))
            }
            .foregroundStyle(Theme.ink)
        }
        .accessibilityLabel("Period: last " + range.short)
    }
}

struct SampleBanner: View {
    @Environment(Session.self) private var session

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Sample app").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink)
            Text("These numbers are simulated. They are not a real site's.").font(.subheadline).foregroundStyle(Theme.ink2)
            Button("Sign in to see your own app") { session.leaveSample() }
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.green)
        }
        .panel()
    }
}
