// GenClass for iPhone: the dashboard in your pocket. The app is a client of genclass.dev's API (Core/API.swift); it
// observes nothing on the phone and sends nothing about it.
//
// Invariants:
// - Going to the background keeps the numbers on screen for the next launch (Store.persist).
// - Coming back to the front after being away refreshes what is old (Store.resume: everything when the numbers are
//   over a minute old, else only who is on the current app's site now), so a count from before the phone was put away
//   is never shown as now. A launch is not a coming back: the tabs' own first refresh covers it.

import SwiftUI

@main
struct GenClassApp: App {
    @State private var session: Session
    @State private var store: Store
    @State private var cluks: CluksModel
    /** the app went to the background since it was last in front */
    @State private var away = false
    @Environment(\.scenePhase) private var phase

    init() {
        let session = Session()
        let store = Store(session: session)
        _session = State(initialValue: session)
        _store = State(initialValue: store)
        _cluks = State(initialValue: CluksModel(session: session, store: store))
    }

    var body: some Scene {
        WindowGroup {
            Root()
                .environment(session)
                .environment(store)
                .environment(cluks)
                .tint(Theme.green)
        }
        .onChange(of: phase) { _, now in
            switch now {
            case .background:
                store.persist()
                away = true
            case .active where away:
                away = false
                Task { await store.resume() }
            default:
                break
            }
        }
    }
}

/** Signed out: the sign-in. Signed in, or looking at the sample app: the tabs. */
struct Root: View {
    @Environment(Session.self) private var session
    @Environment(Store.self) private var store
    @Environment(CluksModel.self) private var cluks

    var body: some View {
        Group {
            switch session.state {
            case .signedOut:
                SignInView().transition(.opacity)
            case .signedIn, .sample:
                MainView().transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.25), value: session.state)
        .onChange(of: session.state) { _, _ in
            // another person, or nobody: nothing of the last one stays on screen
            store.reset()
            cluks.reset()
        }
    }
}
