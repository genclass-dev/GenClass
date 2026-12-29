// The small parts the screens share: a number with its label, a bar list, the plan line, the states a screen can be in
// while it loads or has no app. Views only; no loading and no rules here.
//
// Invariants:
// - Nothing here moves on its own: no timer, no pulse, nothing that dims or redraws while a screen waits (the owner's
//   rule: views stay still). LiveClock redraws once, at the moment a live count stops being "now", and never ticks.
// - A status word is one of the dashboard's five, in its degree's colour; an app that has sent nothing yet has none
//   and is drawn in plain ink (Verdict.waiting).

import SwiftUI

/** A number with its label and, under it, how it changed. */
struct StatTile: View {
    var label: String
    var value: String
    var note: String?
    var tint: Color = Theme.ink

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.footnote).foregroundStyle(Theme.ink3).lineLimit(1)
            Text(value).font(.title2.weight(.semibold)).monospacedDigit().foregroundStyle(tint).lineLimit(1).minimumScaleFactor(0.6)
                .contentTransition(.numericText())
            if let note {
                Text(note).font(.caption2).foregroundStyle(Theme.ink3).lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/** Two tiles a row; the tiles of a row are as tall as the taller one, their text at the top. Rows are `GridRow`s of `.tile()`s. */
struct TileGrid<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        Grid(horizontalSpacing: Theme.gap, verticalSpacing: Theme.gap) { content }
    }
}

extension View {
    /** A stat tile in a `TileGrid`: fills its cell and its row's height, panel around it. */
    func tile() -> some View {
        frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).panel()
    }
}

/**
 * The app's status in words, coloured by degree. No dot. An app that has sent nothing yet (`verdict.waiting`) has no
 * status: its line, "Waiting for the first page load", is drawn in Theme.ink3, never in a status colour.
 */
struct StatusWord: View {
    var verdict: Verdict
    var font: Font = .subheadline.weight(.semibold)

    var body: some View {
        Text(verdict.title).font(font).foregroundStyle(verdict.waiting ? Theme.ink3 : Theme.status(verdict.level))
    }
}

/** Rows of a name, a bar and a count: the dashboard's breakdown lists. */
struct BarList: View {
    struct Row: Identifiable {
        var id: String
        var title: String
        var subtitle: String?
        var count: Int
        var tint: Color = Theme.bar
    }

    var rows: [Row]
    var limit: Int = 6
    var mono = false

    var body: some View {
        let shown = Array(rows.prefix(limit))
        let top = max(1, shown.map(\.count).max() ?? 1)
        VStack(spacing: 10) {
            ForEach(shown) { r in
                VStack(alignment: .leading, spacing: 5) {
                    HStack(alignment: .firstTextBaseline) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(r.title).font(mono ? .subheadline.monospaced() : .subheadline).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                            if let s = r.subtitle {
                                Text(s).font(.caption.monospaced()).foregroundStyle(Theme.ink3).lineLimit(1).truncationMode(.middle)
                            }
                        }
                        Spacer(minLength: 8)
                        Text(Format.number(r.count)).font(.subheadline.weight(.medium)).monospacedDigit().foregroundStyle(Theme.ink2)
                    }
                    GeometryReader { g in
                        ZStack(alignment: .leading) {
                            Rectangle().fill(Theme.rule)
                            Rectangle().fill(r.tint).frame(width: max(2, g.size.width * CGFloat(r.count) / CGFloat(top)))
                        }
                    }
                    .frame(height: 3)
                    .clipShape(Capsule())
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/**
 * Draws `content` with the time now, and once more at `until`: the moment a count of who is on the site stops being
 * "now" (Store.liveUntil). One redraw at that moment and none before it, so an old count goes away without a ticking
 * timer (views stay still). The time is handed to `content`, so what depends on it is worked out again.
 */
struct LiveClock<Content: View>: View {
    var until: Date?
    @ViewBuilder var content: (Date) -> Content

    var body: some View {
        TimelineView(.explicit(until.map { [$0] } ?? [])) { _ in
            // the time it is, not the schedule's: the first drawing comes before `until`
            content(Date())
        }
    }
}

/** A part the app's plan leaves out: the server's own plan name, and where it starts. */
struct PlanLine: View {
    var text: String
    var url: URL?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(text).font(.subheadline).foregroundStyle(Theme.ink2)
            if let url {
                Link("See plans", destination: url).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.green)
            }
        }
        .panel()
    }
}

/** What only the app's recordings show, in no list here: how many, and the way to the dashboard, which has them. */
struct RecordedLine: View {
    var stats: AppStats

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(Format.plural(stats.recorded, "problem", "problems") + (stats.problems > 0 ? " more in recordings." : " in recordings.")).font(.subheadline).foregroundStyle(Theme.ink2)
            if let url = stats.dashboardURL {
                Link("Open the dashboard", destination: url).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.green)
            }
        }
        .panel()
    }
}

/** A screen that has nothing to show yet, or cannot: a line, and what to do. */
struct Notice: View {
    var title: String
    var text: String?
    var action: String?
    var run: (() -> Void)?

    var body: some View {
        VStack(spacing: 10) {
            Text(title).font(.headline).foregroundStyle(Theme.ink).multilineTextAlignment(.center)
            if let text {
                Text(text).font(.subheadline).foregroundStyle(Theme.ink2).multilineTextAlignment(.center)
            }
            if let action, let run {
                Button(action, action: run).buttonStyle(QuietButton()).padding(.top, 4)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 36)
        .padding(.horizontal, 24)
    }
}

/** Rows standing in for numbers that are on their way: still, empty panels (nothing pulses). */
struct LoadingRows: View {
    var count = 3

    var body: some View {
        VStack(spacing: Theme.gap) {
            ForEach(0 ..< count, id: \.self) { _ in
                RoundedRectangle(cornerRadius: Theme.radius, style: .continuous)
                    .fill(Theme.panel)
                    .frame(height: 96)
                    .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).strokeBorder(Theme.rule, lineWidth: 1))
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Loading")
    }
}

/**
 * What a tab about the current app (Store.currentApp) shows while there is none: the account's list of apps could not
 * load (Try again unless asking again cannot help), it is on its way, or the account has no app yet. It reads the
 * Store and holds nothing. The same on every tab, so Overview, Live, Problems and Cluks never disagree.
 */
struct NoCurrentApp: View {
    @Environment(Store.self) private var store
    /** the line after "No apps yet"'s set-up step: what this tab shows once there is an app */
    var then: String
    /** while the apps load: still panels (a page of numbers), or one small spinner (a chat) */
    var rows = true

    var body: some View {
        if let e = store.overviewError {
            Notice(title: "Could not load your app", text: e.line, action: e.isFinal ? nil : "Try again") { Task { await store.refresh() } }
        } else if store.overview == nil || !store.apps.isEmpty {
            // the apps are on their way, or the most used one is being found (Store.choosingMain)
            if rows {
                LoadingRows()
            } else {
                ProgressView().tint(Theme.ink3).frame(maxWidth: .infinity).padding(.vertical, 36).accessibilityLabel("Loading your app")
            }
        } else {
            Notice(title: "No apps yet", text: "Set up your first app from your computer: run npx genclass in your project's folder. " + then)
        }
    }
}

struct SolidButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.semibold))
            .foregroundStyle(Theme.onGreen)
            .frame(maxWidth: .infinity, minHeight: 50)
            .background(Theme.green.opacity(configuration.isPressed ? 0.8 : 1), in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
    }
}

struct QuietButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 16)
            .frame(minHeight: 40)
            .background(Theme.panel2.opacity(configuration.isPressed ? 0.6 : 1), in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).strokeBorder(Theme.rule, lineWidth: 1))
    }
}

/** A row that opens something: a title, a detail, a chevron. */
struct OpenRow: View {
    var title: String
    var detail: String?
    var symbol: String?

    var body: some View {
        HStack(spacing: 12) {
            if let symbol {
                Image(systemName: symbol).font(.body).foregroundStyle(Theme.ink2).frame(width: 24)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.body).foregroundStyle(Theme.ink)
                if let detail {
                    Text(detail).font(.footnote).foregroundStyle(Theme.ink3).lineLimit(2)
                }
            }
            Spacer(minLength: 8)
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Theme.ink3)
        }
        .contentShape(Rectangle())
    }
}

extension View {
    /** The screens' page: the paper colour behind a scrolling column. */
    func page() -> some View {
        self.background(Theme.paper.ignoresSafeArea())
    }
}
