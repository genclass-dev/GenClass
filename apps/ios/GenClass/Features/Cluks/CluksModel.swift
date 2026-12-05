// Cluks on the phone: a conversation about the current app (Store.currentApp, the app every tab shows). Each question
// goes to genclass.dev (POST /api/cli/ask), where the model answers from that app's own dashboard numbers; the answer
// comes back whole.
//
// Invariants:
// - A conversation belongs to its app: each app has its own, and switching the current app shows that app's. An answer
//   still on its way when the app is switched lands in the conversation it was asked in.
// - Conversations live in memory only: they are gone when the app closes, when the person starts a new chat (that
//   app's only), signs out or changes account. Nothing asked or answered is written to disk or logged, here or on the
//   server.
// - A question carries the app's id, the period and at most the three earlier questions and answers of its
//   conversation (the server's own limit). Nothing about the phone is sent.
// - What the server says is shown as text. When there is no answer the reason is said plainly: no model on this
//   server, the day's questions used, the plan, an app no longer in the account, or a failure. A request whose
//   conversation was closed (a new chat, a sign-out) is never shown (APIError.of gives nil for it).

import Foundation
import Observation

@MainActor
@Observable
final class CluksModel {
    struct Message: Identifiable, Equatable {
        enum Role: Equatable { case person, cluks, notice }
        let id: Int
        var role: Role
        var text: String
        /** where the plan with more questions starts, when the server named it */
        var link: URL? = nil
    }

    /** One app's conversation: what was said, the turns sent back with the next question, and whether an answer is on its way. */
    struct Conversation {
        var messages: [Message] = []
        var answered: [(q: String, a: String)] = []
        var thinking = false
    }

    /** the longest question the server reads (telemetry-worker/src/ask.ts MAX_QUESTION) */
    static let maxQuestion = 600
    static let starters = ["What's going on with my app?", "What should I fix first?", "Where do visitors drop off?", "Is anything slow?"]

    /** every app's conversation by the app's id, while the app runs */
    private(set) var conversations: [String: Conversation] = [:]

    private let session: Session
    private let store: Store
    /** the question on its way, per app; cancelled when that app's conversation is closed */
    @ObservationIgnored private var tasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var next = 0

    init(session: Session, store: Store) {
        self.session = session
        self.store = store
    }

    /** The app the questions are about: the current app of every tab (AppSwitcher changes it). */
    var app: Project? { store.currentApp }

    /** The current app's conversation. */
    var messages: [Message] { app.flatMap { conversations[$0.id]?.messages } ?? [] }

    /** An answer about the current app is on its way. */
    var thinking: Bool { app.flatMap { conversations[$0.id]?.thinking } ?? false }

    /** Starts the current app's conversation again; the other apps' stay. */
    func newChat() {
        guard let id = app?.id else { return }
        tasks[id]?.cancel()
        tasks[id] = nil
        conversations[id] = nil
    }

    /** Forgets every conversation: on sign-out and when the person changes. */
    func reset() {
        for t in tasks.values { t.cancel() }
        tasks = [:]
        conversations = [:]
    }

    func send(_ raw: String) {
        let question = String(raw.trimmingCharacters(in: .whitespacesAndNewlines).prefix(Self.maxQuestion))
        guard !question.isEmpty, let id = app?.id, conversations[id]?.thinking != true else { return }
        add(id, .person, question)
        conversations[id, default: Conversation()].thinking = true
        let api = session.api
        let history = conversations[id]?.answered ?? []
        tasks[id] = Task { [weak self] in
            let result: Result<AskAnswer, Error>
            do { result = .success(try await api.ask(app: id, range: .week, question: question, history: history)) } catch { result = .failure(error) }
            // a new chat or a sign-out closed this conversation while the answer was on its way: it is not shown
            guard let self, !Task.isCancelled else { return }
            self.answered(id, question, result)
        }
    }

    /** The answer to `question` in app `id`'s conversation, or why there is none. */
    private func answered(_ id: String, _ question: String, _ result: Result<AskAnswer, Error>) {
        tasks[id] = nil
        guard conversations[id] != nil else { return }
        conversations[id]?.thinking = false
        switch result {
        case .success(let a):
            if let text = a.answer {
                conversations[id]?.answered.append((question, text))
                add(id, .cluks, text)
            } else {
                switch a.why {
                case "no-model": add(id, .notice, "Cluks is not set up on this GenClass server.")
                case "limit": add(id, .notice, "You have used today's questions. They start again at midnight UTC.", link: a.upgradeURL)
                default: add(id, .notice, "Cluks could not answer just now. Ask again in a moment.")
                }
            }
        case .failure(let error):
            guard let e = APIError.of(error) else { return }
            switch e.kind {
            case .signedOut:
                session.sessionEnded()
            case .gone:
                // the app left the account (deleted, moved, a seat that ended): the list of apps is asked for again,
                // and the current app falls back to one still there
                add(id, .notice, e.line)
                Task { await store.refresh() }
            default:
                add(id, .notice, e.line, link: e.upgradeURL)
            }
        }
    }

    private func add(_ id: String, _ role: Message.Role, _ text: String, link: URL? = nil) {
        conversations[id, default: Conversation()].messages.append(Message(id: next, role: role, text: text, link: link))
        next += 1
    }
}
