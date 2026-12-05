// The four tabs and the bar under them, with Cluks in the middle. Each tab keeps its own place (its navigation and
// its scroll position) while another is in front; a tab is built the first time it is opened.
//
// Invariants:
// - Every tab is about the current app (Store.currentApp; the owner, 2026-12-04: "the overview should be about the
//   one app"): Overview is its dashboard, Live its visitors, Problems its problems, Cluks a chat about it. The
//   AppSwitcher at the top of a tab changes it for all of them; nothing adds anything up across apps.
// - The Live tab's badge is the current app's visitors on its site now (Store.liveCount: nil once the last answer is
//   older than Store.liveFor, so an old count is never shown as now; it goes away at that moment, LiveClock), and
//   VoiceOver reads it with the tab.
// - Every opened tab stays alive under the one shown; each tab's views get `tabInFront` (VisitStoryView.swift) so
//   only the tab in front asks the server on its own.
// - A visit opened in a tab belongs to the app it was opened in: when the current app changes (a pick in any tab or
//   in Cluks, or the app leaving the account), every tab goes back to its first page, so no tab still shows, or asks
//   the server about, the app before.

import SwiftUI

enum MainTab: Hashable, CaseIterable {
    case home, live, problems, account

    var title: String {
        switch self {
        case .home: return "Overview"
        case .live: return "Live"
        case .problems: return "Problems"
        case .account: return "Account"
        }
    }

    var symbol: String {
        switch self {
        case .home: return "square.grid.2x2"
        case .live: return "dot.radiowaves.left.and.right"
        case .problems: return "exclamationmark.triangle"
        case .account: return "person.crop.circle"
        }
    }
}

/** Where a tap leads inside a tab. An app is never a place to go: it is the current app every tab already shows. */
enum Route: Hashable {
    case visit(app: String, rec: String)
}

struct MainView: View {
    @Environment(Store.self) private var store
    @Environment(Session.self) private var session
    @State private var tab: MainTab = .home
    @State private var opened: Set<MainTab> = [.home]
    @State private var showCluks = false
    /** what each tab has opened over its first page (the visits): emptied when the current app changes */
    @State private var paths: [MainTab: [Route]] = [:]

    var body: some View {
        ZStack {
            ForEach(MainTab.allCases, id: \.self) { t in
                if opened.contains(t) {
                    screen(t)
                        .opacity(tab == t ? 1 : 0)
                        .allowsHitTesting(tab == t)
                        .accessibilityHidden(tab != t)
                }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            let app = store.currentApp
            // the badge goes away by itself once its answer is older than Store.liveFor: one redraw then, no ticking
            LiveClock(until: app.flatMap { store.liveUntil($0.id) }) { now in
                BottomBar(tab: tab, live: app.flatMap { store.liveCount($0.id, now: now) }, liveApp: app?.name) { t in
                    opened.insert(t)
                    tab = t
                } cluks: {
                    showCluks = true
                }
            }
        }
        .ignoresSafeArea(.keyboard)
        .sheet(isPresented: $showCluks) {
            CluksView()
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        }
        // the first refresh, and again after a reset (a sign-in, the sample), whichever of the two SwiftUI ran first
        .task(id: store.generation) { await store.refresh() }
        // another app is current: a visit of the app before, open in any tab, closes (and stops asking about it)
        .onChange(of: store.currentApp?.id) { _, _ in
            if paths.values.contains(where: { !$0.isEmpty }) { paths = [:] }
        }
    }

    @ViewBuilder
    private func screen(_ t: MainTab) -> some View {
        NavigationStack(path: Binding(get: { paths[t] ?? [] }, set: { paths[t] = $0 })) {
            Group {
                switch t {
                case .home: HomeView()
                case .live: LiveView(active: tab == .live)
                case .problems: ProblemsView()
                case .account: AccountView()
                }
            }
            .navigationDestination(for: Route.self) { route in
                switch route {
                case .visit(let app, let rec): VisitStoryView(appID: app, rec: rec)
                }
            }
        }
        // a hidden tab stays alive under the one shown: what asks the server on its own asks only in the tab in front
        .environment(\.tabInFront, tab == t)
    }
}

struct BottomBar: View {
    var tab: MainTab
    /** visitors on the current app's site right now, when known (Store.liveNow) */
    var live: Int?
    /** the current app's name, for what VoiceOver reads with the Live tab */
    var liveApp: String?
    var select: (MainTab) -> Void
    var cluks: () -> Void

    var body: some View {
        HStack(alignment: .bottom, spacing: 0) {
            item(.home)
            item(.live)
            Button(action: cluks) {
                VStack(spacing: 4) {
                    CluksMark(size: 38, color: Theme.onGreen)
                        .frame(width: 58, height: 58)
                        .background(Theme.green, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Theme.paper, lineWidth: 3))
                    Text("Cluks").font(.system(size: 10, weight: .semibold)).foregroundStyle(Theme.ink2)
                }
                .offset(y: -10)
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(Pressable())
            .accessibilityLabel("Ask Cluks")
            item(.problems)
            item(.account)
        }
        .padding(.horizontal, 6)
        .padding(.top, 8)
        .frame(height: 56, alignment: .bottom)
        .background(alignment: .top) {
            Theme.panel.ignoresSafeArea(edges: .bottom)
                .overlay(alignment: .top) { Rectangle().fill(Theme.rule).frame(height: 1) }
        }
    }

    private func item(_ t: MainTab) -> some View {
        Button {
            select(t)
        } label: {
            VStack(spacing: 4) {
                Image(systemName: t.symbol)
                    .font(.system(size: 20, weight: tab == t ? .semibold : .regular))
                    .frame(height: 24)
                    .overlay(alignment: .topTrailing) {
                        if t == .live, let live, live > 0 {
                            Text(live > 99 ? "99+" : "\(live)")
                                .font(.system(size: 10, weight: .bold)).monospacedDigit()
                                .foregroundStyle(Theme.onGreen)
                                .padding(.horizontal, 5).frame(minWidth: 16, minHeight: 16)
                                .background(Theme.green, in: Capsule())
                                .offset(x: 14, y: -6)
                        }
                    }
                Text(t.title).font(.system(size: 10, weight: tab == t ? .semibold : .regular))
            }
            .foregroundStyle(tab == t ? Theme.green : Theme.ink3)
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(Pressable())
        .accessibilityLabel(t.title)
        .accessibilityValue(t == .live ? liveWords : "")
        .accessibilityAddTraits(tab == t ? .isSelected : [])
    }

    /** What the Live tab's badge says, in words: "3 visitors on Polar Parts now"; empty when the badge shows nothing. */
    private var liveWords: String {
        guard let live, live > 0 else { return "" }
        return Format.plural(live, "visitor", "visitors") + " on " + (liveApp ?? "the site") + " now"
    }
}

struct Pressable: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.94 : 1)
            .animation(.spring(duration: 0.2), value: configuration.isPressed)
    }
}
