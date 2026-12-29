// How an app is doing, in degrees: the dashboard's own status line (telemetry-worker/src/pages.ts verdictOf), so the
// phone and the website never disagree about the same numbers.
//
//   Waiting          the app has never sent anything (no last event): no status at all, as the dashboard draws none
//                    until the first event (pages.ts render: "Waiting for the first event")
//   Nothing arrived  no page load in the period, from an app that had some before
//   Healthy          nothing in the period
//   Minor issues     every problem fixed live; or problems not fixed live on under 1 in 200 page loads; or measured
//                    checks on under 1 in 10; or cosmetic checks only, however many; or nothing counted and problems
//                    in recordings, or rage clicks
//   Needs attention  problems on 1 in 200 to 1 in 50; errors; checks that are not cosmetic on 1 in 10 or more
//   Serious          problems on 1 in 50 to 1 in 10
//   Critical         problems on 1 in 10 page loads or more
//
// Invariants:
// - Pure: the same numbers give the same words. Without page loads to compare, the count alone decides: 10, 100, 1,000.
// - A change to the rule is made in pages.ts first and copied here (VerdictTests holds the cases).
// - The status words are only Healthy, Minor issues, Needs attention, Serious and Critical. A waiting app has none of
//   them: `waiting` is true, its title says what it waits for, and a screen draws it in Theme.ink3, never in a status
//   colour (its `level` is `.minor` only so that a screen that does not look at `waiting` still draws it in plain ink,
//   never in Healthy's green).

import Foundation

struct Verdict: Sendable, Equatable {
    enum Level: Int, Sendable, Comparable {
        case ok, minor, warn, bad
        static func < (a: Level, b: Level) -> Bool { a.rawValue < b.rawValue }
    }

    var level: Level
    var title: String
    var detail: String
    /** the app has never sent anything: no status word, no status colour (see the header) */
    var waiting: Bool = false

    init(level: Level, title: String, detail: String, waiting: Bool = false) {
        self.level = level
        self.title = title
        self.detail = detail
        self.waiting = waiting
    }

    /** An app that has sent nothing yet. */
    static let waitingForFirstLoad = Verdict(level: .minor, title: "Waiting for the first page load", detail: "Its numbers show here once the app sends its first page load.", waiting: true)

    init(_ s: AppStats) {
        if s.waiting {
            let w = Verdict.waitingForFirstLoad
            self.init(level: w.level, title: w.title, detail: w.detail, waiting: true)
            return
        }
        let loads = s.pageLoads
        let errs = s.errors
        // a fix still in place counts as fixed live, for the model's problems and the checks' alike
        let bugs = max(0, s.found - s.fixedLive)
        let chk = max(0, s.checks - s.checksFixed)

        func share(_ x: Int) -> String {
            // a page load can meet several, so a count above the loads is no share of them
            guard loads > 0, x <= loads else { return "" }
            let p = 100 * Double(x) / Double(loads)
            return ", on " + (p < 1 ? "under 1%" : "\(Int(p.rounded()))%") + " of page loads"
        }

        if s.problems == 0, errs == 0, s.recorded > 0 {
            // in no total, and there to fix
            self.init(level: .minor, title: "Minor issues", detail: Format.plural(s.recorded, "problem", "problems") + " in recordings")
        } else if s.nothingArrived {
            // a site that sends nothing is not known to be well
            self.init(level: .minor, title: "Nothing arrived", detail: s.range.inWords.prefix(1).uppercased() + s.range.inWords.dropFirst())
        } else if s.problems == 0, errs == 0 {
            if s.rageClicks > 0 {
                self.init(level: .minor, title: "Minor issues", detail: Format.plural(s.rageClicks, "rage click", "rage clicks") + " " + s.range.inWords)
            } else {
                self.init(level: .ok, title: "Healthy", detail: "No problems " + s.range.inWords)
            }
        } else if bugs > 0 {
            let rate: Double = loads > 0 ? Double(bugs) / Double(loads) : bugs >= 1000 ? 0.1 : bugs >= 100 ? 0.02 : bugs >= 10 ? 0.005 : 0
            let sub = Format.plural(bugs, "problem", "problems") + " not fixed live" + share(bugs)
            if rate >= 0.1 {
                self.init(level: .bad, title: "Critical", detail: sub)
            } else if rate >= 0.02 {
                self.init(level: .bad, title: "Serious", detail: sub)
            } else if rate >= 0.005 || errs > 0 {
                self.init(level: .warn, title: "Needs attention", detail: sub)
            } else {
                self.init(level: .minor, title: "Minor issues", detail: sub)
            }
        } else if errs > 0 {
            self.init(level: .warn, title: "Needs attention", detail: Format.plural(errs, "error", "errors") + " " + s.range.inWords)
        } else if chk > 0 {
            let felt = min(s.checksFelt, chk)
            let sub = felt > 0 ? Format.plural(chk, "measured check", "measured checks") + " not fixed live" + share(chk) : Format.plural(chk, "cosmetic issue", "cosmetic issues") + share(chk)
            let often = loads > 0 ? Double(felt) / Double(loads) >= 0.1 : felt >= 100
            self.init(level: often ? .warn : .minor, title: often ? "Needs attention" : "Minor issues", detail: sub)
        } else {
            self.init(level: .minor, title: "Minor issues", detail: "All fixed live, not yet in the code")
        }
    }
}
