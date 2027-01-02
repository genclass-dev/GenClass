// A JSON value read leniently, the way the genclass command reads genclass.dev's answers (packages/cli/src/api.mjs):
// a missing or mistyped field is nil or zero, never a failed screen.
//
// Invariants:
// - Pure and Sendable. Nothing here throws: bytes that are not JSON are `.null`.
// - `count` is a whole number that is never negative, as the command's own count() is, and never above `JSON.most`:
//   a number too big for an Int (1e300) would stop the app when turned into one, and sums of counts must not overflow.

import Foundation

enum JSON: Sendable, Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSON])
    case object([String: JSON])

    init(data: Data) {
        guard let any = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else {
            self = .null
            return
        }
        self = JSON(any: any)
    }

    init(any: Any) {
        if let n = any as? NSNumber {
            // JSONSerialization hands true and false over as CFBoolean, every other number as a plain NSNumber
            self = CFGetTypeID(n) == CFBooleanGetTypeID() ? .bool(n.boolValue) : .number(n.doubleValue)
        } else if let s = any as? String {
            self = .string(s)
        } else if let a = any as? [Any] {
            self = .array(a.map { JSON(any: $0) })
        } else if let d = any as? [String: Any] {
            self = .object(d.mapValues { JSON(any: $0) })
        } else {
            self = .null
        }
    }

    subscript(key: String) -> JSON {
        if case .object(let o) = self { return o[key] ?? .null }
        return .null
    }

    subscript(index: Int) -> JSON {
        if case .array(let a) = self, a.indices.contains(index) { return a[index] }
        return .null
    }

    var isNull: Bool { self == .null }

    /** A string as it was sent, or nil for anything else. */
    var string: String? {
        if case .string(let s) = self { return s }
        return nil
    }

    /** A string cut to `max` characters, or nil when there is none or it is empty. */
    func text(_ max: Int = 200) -> String? {
        guard let s = string, !s.isEmpty else { return nil }
        return String(s.prefix(max))
    }

    /** A finite number, or nil. */
    var number: Double? {
        if case .number(let n) = self, n.isFinite { return n }
        return nil
    }

    /** A whole number that is never negative; zero for anything that is not a number. */
    var count: Int {
        guard let n = number else { return 0 }
        return Self.whole(n)
    }

    /**
     * The largest count read from an answer: far above any real one, and small enough that adding a few thousand of
     * them, or multiplying one by 100 for a share, stays an Int.
     */
    static let most = 1_000_000_000_000_000

    /** A finite number as a count: rounded, never negative, never above `most` (Int(1e300) would trap). */
    static func whole(_ n: Double) -> Int {
        guard n.isFinite, n > 0 else { return 0 }
        let r = n.rounded()
        return r >= Double(most) ? most : Int(r)
    }

    /** A whole number, or nil when the server sent none (a limit that does not apply). */
    var countOrNil: Int? { number == nil ? nil : count }

    /** True only for a JSON true. */
    var flag: Bool { self == .bool(true) }

    var items: [JSON] {
        if case .array(let a) = self { return a }
        return []
    }

    var fields: [String: JSON] {
        if case .object(let o) = self { return o }
        return [:]
    }

    /** An ISO 8601 time, with or without fractions of a second, or a day (Dates.parse). */
    var date: Date? {
        guard let s = string else { return nil }
        return Dates.parse(s)
    }

    /** This object without one of its keys. */
    func without(_ key: String) -> JSON {
        guard case .object(var o) = self else { return self }
        o[key] = nil
        return .object(o)
    }

    /** The bytes of this value as JSON, for a request body. */
    var data: Data {
        (try? JSONSerialization.data(withJSONObject: any, options: [.fragmentsAllowed])) ?? Data("null".utf8)
    }

    private var any: Any {
        switch self {
        case .null: return NSNull()
        case .bool(let b): return b
        case .number(let n): return n
        case .string(let s): return s
        case .array(let a): return a.map(\.any)
        case .object(let o): return o.mapValues(\.any)
        }
    }
}

enum Dates {
    /**
     * "2026-12-05T02:00:02.494Z", "2026-12-05T02:00:02Z", an hour bucket "2026-12-05T02" (a UTC hour, an instant the
     * phone shows in its own time, as the dashboard does) or a day "2026-12-05" (see `day`).
     */
    static func parse(_ s: String, calendar: Calendar = .current) -> Date? {
        if let d = try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(s) { return d }
        if let d = try? Date.ISO8601FormatStyle().parse(s) { return d }
        if s.count == 13, let d = try? Date.ISO8601FormatStyle().parse(s + ":00:00Z") { return d }
        if s.count == 10 { return day(s, calendar: calendar) }
        return nil
    }

    /**
     * A day key ("2026-12-03", the collector's UTC day, dashboard.ts dayKey) as the start of that same calendar day in
     * the phone's time zone. The dashboard labels a day bucket with its own date whatever the reader's zone (pages.ts
     * label: timeZone "UTC"); UTC midnight would fall on the evening before west of UTC, and a chart binned by the
     * phone's calendar would draw and label every day one day early.
     */
    static func day(_ s: String, calendar: Calendar = .current) -> Date? {
        let parts = s.split(separator: "-", omittingEmptySubsequences: false)
        guard s.count == 10, parts.count == 3, parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              let y = Int(parts[0]), let m = Int(parts[1]), let d = Int(parts[2]), (1 ... 12).contains(m), (1 ... 31).contains(d)
        else { return nil }
        // a day the calendar does not have (2026-02-31) rolls over: refused, not moved
        guard let date = calendar.date(from: DateComponents(year: y, month: m, day: d)), calendar.component(.day, from: date) == d else { return nil }
        return date
    }
}
