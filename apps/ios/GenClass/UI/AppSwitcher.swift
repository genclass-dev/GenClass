// The current app's name, at the top of a tab: the app the whole phone is about (Store.currentApp). With more than one
// app in the account it is a menu of them by name, the current one ticked; picking one makes it current for Overview,
// Live, Cluks and Problems together (Store.select). With one app it is just its name.
//
// Invariants:
// - It reads the Store from the environment and holds no state of its own: what it shows is Store.currentApp.
// - Plain words only: the app's own name, no count of apps and nothing added up across them.
// - Made for a toolbar's .principal placement or the top of a page: one line, cut at the end when long.

import SwiftUI

struct AppSwitcher: View {
    @Environment(Store.self) private var store

    var body: some View {
        if let app = store.currentApp {
            if store.apps.count > 1 {
                Menu {
                    Picker("App", selection: Binding(get: { app.id }, set: { store.select($0) })) {
                        ForEach(store.apps) { a in
                            Text(a.name).tag(a.id)
                        }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(app.name).font(.headline).lineLimit(1).truncationMode(.tail)
                        Image(systemName: "chevron.down").font(.caption2.weight(.bold)).accessibilityHidden(true)
                    }
                    .foregroundStyle(Theme.ink)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel("App: " + app.name)
                .accessibilityHint("Switches the app")
            } else {
                Text(app.name)
                    .font(.headline).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.tail)
                    .accessibilityLabel("App: " + app.name)
            }
        }
    }
}
