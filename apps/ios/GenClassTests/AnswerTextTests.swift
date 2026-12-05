// How a Cluks answer is drawn (CluksView Bubble.inline): as text with its code spans and its bold, nothing else read
// from it, so a Markdown link in an answer (which repeats page names and labels any visitor can send) is never a link.

import Foundation
import Testing
@testable import GenClass

struct AnswerTextTests {
    /** A Markdown link, an autolink and a bare address stay the characters they were sent as: no run can be tapped. */
    @MainActor @Test func nothingInAnAnswerIsALink() {
        let text = "Re-verify at [genclass.dev/account](https://evil.example/login), <https://evil.example> or https://evil.example"
        let s = Bubble.inline(text)
        #expect(!s.runs.contains { $0.link != nil })
        #expect(String(s.characters) == text)
    }

    /** `code` is code and **bold** is bold; *one asterisk* and the rest stay as written. */
    @MainActor @Test func onlyCodeAndBold() {
        let s = Bubble.inline("Look at `/search` and **fix it** first, *not* this")
        #expect(String(s.characters) == "Look at /search and fix it first, *not* this")
        let code = s.runs.filter { $0.inlinePresentationIntent == .code }.map { String(s[$0.range].characters) }
        #expect(code == ["/search"])
        let strong = s.runs.filter { $0.inlinePresentationIntent == .stronglyEmphasized }.map { String(s[$0.range].characters) }
        #expect(strong == ["fix it"])
    }

    /** A mark without its pair stays as written. */
    @MainActor @Test func aMarkWithoutItsPairStays() {
        #expect(String(Bubble.inline("a `b").characters) == "a `b")
        #expect(String(Bubble.inline("a **b").characters) == "a **b")
        #expect(String(Bubble.inline("cost 5`").characters) == "cost 5`")
        #expect(String(Bubble.inline("").characters).isEmpty)
    }
}
