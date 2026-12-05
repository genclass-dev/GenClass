// One visit as a story: the pages the visitor opened and what they did on each, a line per step, with what went
// wrong marked (GET /api/cli/watch/story). While the visitor is still on the site the story is asked for again every
// few seconds, so new steps appear as they happen.
//
// Invariants:
// - The sentences are the server's (telemetry-worker/src/watch-story.ts), shown as text. The story holds no typed
//   value and no copy of the page: this screen cannot show what a visitor typed.
// - It asks again only while the visit is live, this screen is open, its tab is in front (`tabInFront`) and the app
//   is in front. A hidden tab asks nothing.
// - Views stay still: a new step moves the page to the end only when the person is already at the end; otherwise one
//   line says how many new steps there are, and a tap on it goes there. A failed ask keeps the story on screen.
// - "Live" is said only while the last answer about who is on the site is fresh and its ask did not fail.

import SwiftUI

extension EnvironmentValues {
    /**
     * Whether the tab a view is in is the one in front. MainView keeps every opened tab alive under the one shown, so a
     * hidden tab's views never disappear: a view that asks the server on its own (a live visit, the page timings) asks
     * only while this is true. MainView sets it per tab; true when nothing sets it.
     */
    var tabInFront: Bool {
        get { self[TabInFrontKey.self] }
        set { self[TabInFrontKey.self] = newValue }
    }
}

private struct TabInFrontKey: EnvironmentKey {
    static let defaultValue = true
}

struct VisitStoryView: View {
    @Environment(Store.self) private var store
    @Environment(Session.self) private var session
    @Environment(\.scenePhase) private var phase
    @Environment(\.tabInFront) private var inFront
    var appID: String
    var rec: String

    @State private var story: VisitStory?
    @State private var error: APIError?
    /** the end of the story is on screen: a new step may follow it there */
    @State private var atEnd = false
    /** the height of the visible part of the page */
    @State private var viewport: CGFloat = 0
    /** steps that arrived while the person was reading further up */
    @State private var unseen = 0

    private static let space = "story"

    /** the visitor is on the site, as the last answer says (it keeps the asking going) */
    private var live: Bool { store.visits[appID]?.live?.contains(rec) ?? false }

    /** "Live" only while that answer is fresh (Store.liveFor) and its ask did not fail: never an old "Live" on screen. */
    private func shownLive(_ now: Date) -> Bool {
        live && store.livePollError(appID) == nil && Store.isLive(store.visitsAt[appID], now: now)
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: Theme.gap) {
                    if let story {
                        // drawn again once when the answer stops being "now", never on a ticking timer
                        LiveClock(until: store.liveUntil(appID)) { now in
                            Header(visit: story.visit ?? store.visits[appID]?.visits.first { $0.rec == rec }, story: story, live: shownLive(now))
                        }
                        if !story.problems.isEmpty { Problems(list: story.problems) }
                        if let e = story.error, story.steps.isEmpty {
                            Notice(title: "This visit cannot be read just now", text: e)
                        }
                        ForEach(story.pages) { page in
                            PagePanel(page: page, steps: steps(of: page, in: story))
                        }
                        if story.cut {
                            Text("This visit is longer than a story holds. The rest is in the recording.").font(.footnote).foregroundStyle(Theme.ink3)
                        }
                        if let url = story.dashboardURL {
                            Link(destination: url) {
                                OpenRow(title: "Watch the recording", detail: "Plays in the dashboard on \(session.siteName)", symbol: "play.rectangle")
                            }
                            .panel()
                        }
                        Color.clear.frame(height: 1).id("end")
                            .background {
                                // whether the end is within the visible part: only a change of that writes anything
                                GeometryReader { g in
                                    Color.clear.onChange(of: g.frame(in: .named(Self.space)).minY <= viewport + 40, initial: true) { _, near in
                                        if atEnd != near { atEnd = near }
                                    }
                                }
                            }
                    } else if let error {
                        Notice(title: "Could not load this visit", text: error.line, action: error.isFinal ? nil : "Try again") { Task { await load() } }
                    } else {
                        LoadingRows(count: 3)
                    }
                }
                .padding(.horizontal, Theme.side)
                .padding(.vertical, 12)
            }
            .coordinateSpace(.named(Self.space))
            .background {
                GeometryReader { g in
                    Color.clear.onChange(of: g.size.height, initial: true) { _, h in
                        if viewport != h { viewport = h }
                    }
                }
            }
            .overlay(alignment: .bottom) {
                if unseen > 0 {
                    Button {
                        withAnimation { proxy.scrollTo("end", anchor: .bottom) }
                        unseen = 0
                    } label: {
                        Text(Format.plural(unseen, "new step", "new steps"))
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.onGreen)
                            .padding(.horizontal, 16)
                            .frame(minHeight: 40)
                            .background(Theme.green, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
                    }
                    .buttonStyle(Pressable())
                    .padding(.bottom, 12)
                    .accessibilityHint("Goes to the newest step")
                }
            }
            .onChange(of: story?.steps.count ?? 0) { before, now in
                // a live visit grew: follow it only when the person is at the end, else say so in one line
                guard live, before > 0, now > before else { return }
                if atEnd {
                    withAnimation { proxy.scrollTo("end", anchor: .bottom) }
                } else {
                    unseen += now - before
                }
            }
            .onChange(of: atEnd) { _, now in
                if now, unseen > 0 { unseen = 0 }
            }
        }
        .page()
        .navigationTitle(shownLive(Date()) ? "Live visit" : "Visit")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: phase == .active && inFront) {
            guard phase == .active, inFront else { return }
            // back in front: an ended visit's story does not change, only a live one is asked for again
            if story == nil || live { await load() }
            while !Task.isCancelled, live {
                try? await Task.sleep(for: .seconds(5))
                if Task.isCancelled { return }
                await store.loadVisits(appID)
                await load()
            }
        }
    }

    private func load() async {
        do {
            let s = try await session.api.story(app: appID, rec: rec)
            if story != s { withAnimation(.easeInOut(duration: 0.25)) { story = s } }
            if error != nil { error = nil }
        } catch {
            // a request this screen stopped waiting for (it went away) is nothing to show
            guard let e = APIError.of(error) else { return }
            if e.kind == .signedOut {
                session.sessionEnded()
            } else if story == nil {
                self.error = e
            }
        }
    }

    /** The steps that happened while a page was in front. */
    private func steps(of page: StoryPage, in story: VisitStory) -> [StoryStep] {
        let next = story.pages.first { $0.index == page.index + 1 }?.atMs ?? Int.max
        return story.steps.filter { s in
            page.index == 0 ? s.atMs < next : s.atMs >= page.atMs && s.atMs < next
        }
    }
}

private struct Header: View {
    var visit: Visit?
    var story: VisitStory
    var live: Bool

    var body: some View {
        let device = (visit?.device ?? story.pages.first?.device ?? "").capitalized
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                if let c = visit?.country { Text(Place.flag(c)).font(.title2) }
                Text(visit?.place ?? "A visitor").font(.title3.weight(.semibold)).foregroundStyle(Theme.ink)
                Spacer()
                if live {
                    HStack(spacing: 5) {
                        Image(systemName: "dot.radiowaves.left.and.right").accessibilityHidden(true)
                        Text("Live")
                    }
                    .font(.caption.weight(.semibold)).foregroundStyle(Theme.green)
                }
            }
            // two a row, so "12 min 40 s" and "On the site" fit on a narrow phone and at larger text sizes
            Grid(alignment: .topLeading, horizontalSpacing: 10, verticalSpacing: 12) {
                GridRow {
                    StatTile(label: "On the site", value: Format.length(ms: max(story.lengthMs, visit?.durationMs ?? 0)))
                    StatTile(label: "Pages", value: Format.number(max(story.pages.count, visit?.pages ?? 0)))
                }
                GridRow {
                    StatTile(label: "Clicks", value: Format.number(max(story.pages.map(\.clicks).reduce(0, +), visit?.clicks ?? 0)))
                    StatTile(label: "Device", value: device.isEmpty ? "Unknown" : device)
                }
            }
            if let started = visit?.started {
                Text("Started " + started.formatted(date: .abbreviated, time: .shortened)).font(.caption).foregroundStyle(Theme.ink3)
            }
        }
        .panel(padding: 16)
    }
}

private struct Problems: View {
    var list: [VisitProblem]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("What went wrong").font(.footnote.weight(.semibold)).foregroundStyle(Theme.red)
            ForEach(list.prefix(8)) { p in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: p.kind == "rage" ? "cursorarrow.click.2" : p.kind == "error" ? "xmark.octagon" : "exclamationmark.triangle")
                        .font(.footnote).foregroundStyle(Theme.red).frame(width: 18)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(p.line).font(.subheadline).foregroundStyle(Theme.ink)
                        if let r = p.route { Text(r).font(.caption.monospaced()).foregroundStyle(Theme.ink3) }
                    }
                    Spacer(minLength: 6)
                    if p.count > 1 { Text("×\(p.count)").font(.caption.weight(.semibold)).monospacedDigit().foregroundStyle(Theme.ink2) }
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.redTint, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
    }
}

private struct PagePanel: View {
    var page: StoryPage
    var steps: [StoryStep]

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(page.route).font(.subheadline.monospaced().weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                Text(facts).font(.caption).foregroundStyle(Theme.ink3)
            }
            ForEach(steps) { s in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(Format.clock(ms: s.atMs)).font(.caption.monospaced()).foregroundStyle(Theme.ink3).frame(width: 40, alignment: .trailing)
                    Image(systemName: symbol(s.kind)).font(.caption).foregroundStyle(s.isProblem ? Theme.red : Theme.ink3).frame(width: 16)
                    Text(s.text).font(.subheadline).foregroundStyle(s.isProblem ? Theme.red : Theme.ink).frame(maxWidth: .infinity, alignment: .leading)
                }
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
        }
        .panel()
    }

    private var facts: String {
        var out = ["stayed " + Format.length(ms: page.stayedMs), Format.plural(page.clicks, "click", "clicks")]
        if let fcp = page.fcp { out.append("first paint " + Format.paint(ms: fcp)) }
        if let lcp = page.lcp { out.append("largest paint " + Format.paint(ms: lcp)) }
        if page.rage > 0 { out.append(Format.plural(page.rage, "rage click", "rage clicks")) }
        if page.dead > 0 { out.append(Format.plural(page.dead, "click with no response", "clicks with no response")) }
        if page.errors > 0 { out.append(Format.plural(page.errors, "error", "errors")) }
        return out.joined(separator: " · ")
    }

    private func symbol(_ kind: String) -> String {
        switch kind {
        case "open", "go": return "arrow.right"
        case "click": return "cursorarrow.click"
        case "type": return "keyboard"
        case "pick": return "checklist"
        case "scroll": return "arrow.up.and.down"
        case "resize": return "arrow.up.left.and.arrow.down.right"
        case "rage": return "cursorarrow.click.2"
        case "error": return "xmark.octagon"
        case "finding": return "exclamationmark.triangle"
        case "away": return "moon"
        case "back": return "sun.max"
        case "leave": return "rectangle.portrait.and.arrow.right"
        default: return "circle"
        }
    }
}
