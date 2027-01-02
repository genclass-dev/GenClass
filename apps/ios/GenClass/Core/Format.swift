// Numbers, times and lengths as the screens write them. Pure; no state. Where the dashboard writes the same number,
// this writes it the same way (telemetry-worker/src/pages.ts).

import Foundation

enum Format {
    /** 1,234 */
    static func number(_ n: Int) -> String {
        n.formatted(.number.grouping(.automatic))
    }

    /** 1.2k, 3.4M: for a small tile where the full number does not fit. */
    static func short(_ n: Int) -> String {
        n < 10_000 ? number(n) : n.formatted(.number.notation(.compactName).precision(.significantDigits(2 ... 3)))
    }

    /** "1 problem", "12 problems" */
    static func plural(_ n: Int, _ one: String, _ many: String) -> String {
        number(n) + " " + (n == 1 ? one : many)
    }

    /** "3 min ago", "just now", "2 days ago" */
    static func ago(_ date: Date?, now: Date = Date()) -> String {
        guard let date else { return "never" }
        let s = Int(now.timeIntervalSince(date))
        if s < 45 { return "just now" }
        if s < 3600 { return "\(max(1, s / 60)) min ago" }
        if s < 86_400 { return plural(s / 3600, "hour", "hours") + " ago" }
        return plural(s / 86_400, "day", "days") + " ago"
    }

    /** "45 s", "3 min 20 s", "1 h 4 min" */
    static func length(ms: Int) -> String {
        let s = ms / 1000
        if s < 60 { return "\(s) s" }
        if s < 3600 { return s % 60 == 0 ? "\(s / 60) min" : "\(s / 60) min \(s % 60) s" }
        return "\(s / 3600) h \((s % 3600) / 60) min"
    }

    /** "0:07", "12:41": a moment of a visit, from its start. */
    static func clock(ms: Int) -> String {
        let s = ms / 1000
        return String(format: "%d:%02d", s / 60, s % 60)
    }

    /** "1.3 s", "240 ms": a paint timing. */
    static func paint(ms: Int) -> String {
        ms >= 1000 ? String(format: "%.1f s", Double(ms) / 1000) : "\(ms) ms"
    }

    /**
     * "12%", "under 1%", "99.7%": a whole number, except that a share above 99.5% that is not all of it keeps one
     * decimal, cut down (pages.ts share()), so 997 of 1,000 never reads as 100%.
     */
    static func percent(_ part: Int, of whole: Int) -> String {
        guard whole > 0 else { return "0%" }
        // the same operations in the same order as share(), so the phone and the page round alike
        let p = 100 * Double(part) / Double(whole)
        if p > 0, p < 1 { return "under 1%" }
        if p > 99.5, part < whole { return String(format: "%.1f%%", (p * 10).rounded(.down) / 10) }
        return "\(Int(p.rounded()))%"
    }

    /** "↑ 12 vs the previous 7 days", "same as the 24 hours before", or nil when there is nothing to compare. */
    static func change(now: Int, before: Int?, range: StatsRange) -> String? {
        guard let before else { return nil }
        if before == 0, now == 0 { return nil }
        if before == 0 { return "none in " + range.before }
        let d = now - before
        if d == 0 { return "same as " + range.before }
        return (d > 0 ? "↑ " : "↓ ") + number(abs(d)) + " vs " + range.before
    }
}
