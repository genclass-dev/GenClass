// Cluks's chat: opened from the middle of the bottom bar. A person types a question about the current app, or taps one
// of the starters, and reads the answer. The app's name at the top says which app the questions are about; with more
// than one app it is the AppSwitcher, and picking another app there makes it the current app for every tab and shows
// that app's own conversation (CluksModel).
//
// Invariants:
// - An answer is shown as text: paragraphs, lines that start with "- " as a list, `code` spans in code and **bold** in
//   bold, and nothing else read from it (the dashboard's Cluks shows it the same way, cluks-ui.ts). Nothing in an
//   answer can be tapped: it repeats page names and element labels any visitor can send, so a Markdown link stays the
//   characters it was sent as.
// - Nothing moves on its own while Cluks works on an answer but the system's small spinner.

import SwiftUI

struct CluksView: View {
    @Environment(CluksModel.self) private var cluks
    @Environment(Store.self) private var store
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var draft = ""
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                if session.isSample {
                    Spacer()
                    CluksMark(size: 120).padding(.bottom, 28)
                    Notice(title: "Ask Cluks about your app", text: "Cluks answers questions about your own app from its numbers. Sign in to ask.", action: "Sign in") {
                        dismiss()
                        session.leaveSample()
                    }
                    Spacer()
                } else if let app = cluks.app {
                    conversation(app)
                    composer(app)
                } else {
                    // no app to ask about: the apps could not load, are on their way, or there are none yet
                    Spacer()
                    NoCurrentApp(then: "Then Cluks can tell you what is going on with it.", rows: false)
                        .padding(.horizontal, Theme.side)
                    Spacer()
                }
            }
            .page()
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .principal) { title }
                ToolbarItem(placement: .topBarLeading) {
                    if !session.isSample, !cluks.messages.isEmpty {
                        Button("New chat") { cluks.newChat() }.font(.subheadline).foregroundStyle(Theme.green)
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button { dismiss() } label: { Image(systemName: "xmark").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.ink2) }
                        .accessibilityLabel("Close Cluks")
                }
            }
        }
    }

    /** "Cluks", and under it the app the questions are about: the AppSwitcher, a menu when the account has several. */
    @ViewBuilder
    private var title: some View {
        if session.isSample || store.currentApp == nil {
            Text("Cluks").font(.headline).foregroundStyle(Theme.ink)
        } else {
            VStack(spacing: 0) {
                Text("Cluks").font(.caption).foregroundStyle(Theme.ink3)
                AppSwitcher()
            }
        }
    }

    private func conversation(_ app: Project) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 14) {
                    if cluks.messages.isEmpty {
                        VStack(spacing: 14) {
                            CluksMark(size: 120).padding(.top, 30).padding(.bottom, 6)
                            Text("Hi, I'm Cluks").font(.title2.weight(.bold)).foregroundStyle(Theme.ink)
                            Text("Ask me what is going on with " + app.name + ". I answer from its numbers of the last 7 days.")
                                .font(.subheadline).foregroundStyle(Theme.ink2).multilineTextAlignment(.center)
                            VStack(spacing: 8) {
                                ForEach(CluksModel.starters, id: \.self) { s in
                                    Button {
                                        cluks.send(s)
                                    } label: {
                                        HStack {
                                            Text(s).font(.subheadline).foregroundStyle(Theme.ink)
                                            Spacer()
                                            Image(systemName: "arrow.up.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.ink3)
                                        }
                                        .panel(padding: 13)
                                    }
                                    .buttonStyle(Pressable())
                                }
                            }
                            .padding(.top, 8)
                        }
                        .padding(.horizontal, 8)
                    }
                    ForEach(cluks.messages) { m in
                        Bubble(message: m).id(m.id).transition(.opacity.combined(with: .move(edge: .bottom)))
                    }
                    if cluks.thinking {
                        HStack(spacing: 10) {
                            CluksMark(size: 26)
                            ProgressView().controlSize(.small).tint(Theme.ink3)
                            Text("Working on an answer").font(.subheadline).foregroundStyle(Theme.ink3)
                            Spacer()
                        }
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("Cluks is working on an answer")
                        .transition(.opacity)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, Theme.side)
                .padding(.vertical, 12)
                .animation(.easeOut(duration: 0.22), value: cluks.messages.count)
                .animation(.easeOut(duration: 0.22), value: cluks.thinking)
            }
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: cluks.messages.count) { _, _ in
                withAnimation(.easeOut(duration: 0.25)) { proxy.scrollTo("end", anchor: .bottom) }
            }
            .onChange(of: cluks.thinking) { _, _ in
                withAnimation(.easeOut(duration: 0.25)) { proxy.scrollTo("end", anchor: .bottom) }
            }
            // another app picked: its own conversation, at its end
            .onChange(of: app.id) { _, _ in
                proxy.scrollTo("end", anchor: .bottom)
            }
        }
    }

    private func composer(_ app: Project) -> some View {
        HStack(alignment: .bottom, spacing: 10) {
            TextField("Ask about " + app.name, text: $draft, axis: .vertical)
                .lineLimit(1 ... 5)
                .focused($typing)
                .font(.body)
                .foregroundStyle(Theme.ink)
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
                .background(Theme.panel, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Theme.rule, lineWidth: 1))
                .onChange(of: draft) { _, now in
                    if now.count > CluksModel.maxQuestion { draft = String(now.prefix(CluksModel.maxQuestion)) }
                }
                .onSubmit(send)
            Button(action: send) {
                Image(systemName: "arrow.up")
                    .font(.body.weight(.bold))
                    .foregroundStyle(Theme.onGreen)
                    .frame(width: 44, height: 44)
                    .background(canSend ? Theme.green : Theme.ink3.opacity(0.4), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .disabled(!canSend)
            .accessibilityLabel("Send")
        }
        .padding(.horizontal, Theme.side)
        .padding(.vertical, 10)
        .background(Theme.paper)
        .overlay(alignment: .top) { Rectangle().fill(Theme.rule).frame(height: 1) }
    }

    private var canSend: Bool {
        !cluks.thinking && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func send() {
        guard canSend else { return }
        cluks.send(draft)
        draft = ""
    }
}

struct Bubble: View {
    var message: CluksModel.Message

    var body: some View {
        switch message.role {
        case .person:
            HStack {
                Spacer(minLength: 48)
                Text(message.text)
                    .font(.body).foregroundStyle(Theme.onGreen)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(Theme.green, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            }
        case .cluks:
            HStack(alignment: .top, spacing: 10) {
                CluksMark(size: 26).padding(.top, 1)
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(Array(Self.blocks(message.text).enumerated()), id: \.offset) { _, block in
                        switch block {
                        case .text(let t):
                            Text(Self.inline(t)).frame(maxWidth: .infinity, alignment: .leading)
                        case .list(let items):
                            VStack(alignment: .leading, spacing: 6) {
                                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                                        Text("•").foregroundStyle(Theme.ink3).accessibilityHidden(true)
                                        Text(Self.inline(item)).frame(maxWidth: .infinity, alignment: .leading)
                                    }
                                }
                            }
                        }
                    }
                }
                .font(.body).foregroundStyle(Theme.ink)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        case .notice:
            VStack(alignment: .leading, spacing: 8) {
                Text(message.text).font(.subheadline).foregroundStyle(Theme.ink2)
                if let link = message.link {
                    Link("See plans", destination: link).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.green)
                }
            }
            .panel(padding: 12)
        }
    }

    enum Block: Equatable {
        case text(String)
        case list([String])
    }

    /**
     * An answer as paragraphs and lists. The server asks the model for plain lines, some starting with "- "
     * (telemetry-worker/src/ask.ts): those lines become one list whose items wrap under their own text; a blank line
     * starts a new paragraph.
     */
    static func blocks(_ text: String) -> [Block] {
        var out: [Block] = []
        var para: [String] = []
        var items: [String] = []
        func flush() {
            if !para.isEmpty { out.append(.text(para.joined(separator: "\n"))) }
            if !items.isEmpty { out.append(.list(items)) }
            para = []
            items = []
        }
        for raw in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty {
                flush()
            } else if let mark = ["- ", "• ", "* "].first(where: { line.hasPrefix($0) }) {
                if !para.isEmpty { flush() }
                items.append(String(line.dropFirst(mark.count)).trimmingCharacters(in: .whitespaces))
            } else {
                if !items.isEmpty { flush() }
                para.append(line)
            }
        }
        flush()
        return out
    }

    /**
     * A paragraph or a list item of an answer as text, read by hand for two things only: a span between two backticks
     * is code, a span between two pairs of asterisks is bold. Everything else, a Markdown link, an autolink or an image
     * included, stays the characters it was sent as, so nothing in it can be tapped (the dashboard's Cluks shows its
     * answers the same way: cluks-ui.ts inline(), textContent only). A mark without its pair stays as written.
     */
    static func inline(_ text: String) -> AttributedString {
        var out = AttributedString()
        let spans = text.components(separatedBy: "`")
        for (i, span) in spans.enumerated() {
            let between = i % 2 == 1
            if between, i < spans.count - 1 {
                guard !span.isEmpty else { continue }
                var code = AttributedString(span)
                code.inlinePresentationIntent = .code
                out.append(code)
            } else {
                // outside code, or after a backtick that has no pair (kept)
                out.append(bold(between ? "`" + span : span))
            }
        }
        return out
    }

    /** Text with its **bold** spans in bold; a pair of asterisks without its other pair stays as written. */
    private static func bold(_ text: String) -> AttributedString {
        var out = AttributedString()
        let parts = text.components(separatedBy: "**")
        for (i, part) in parts.enumerated() {
            let between = i % 2 == 1
            if between, i < parts.count - 1 {
                guard !part.isEmpty else { continue }
                var strong = AttributedString(part)
                strong.inlinePresentationIntent = .stronglyEmphasized
                out.append(strong)
            } else if !part.isEmpty || between {
                out.append(AttributedString(between ? "**" + part : part))
            }
        }
        return out
    }
}
