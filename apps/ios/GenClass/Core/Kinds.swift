// What each kind of problem is called, what it means, how it is usually fixed and what it does to a visitor: the
// dashboard's own words and order. Resources/kinds.json is written from packages/cli/src/kinds.mjs, which a test keeps
// equal to the dashboard page; regenerate it with apps/ios/dev/kinds.mjs when that changes.
//
// Invariants:
// - Pure after the first read. A kind the table does not have keeps its own name; nothing is guessed about it.

import Foundation

struct KindInfo: Sendable, Equatable {
    var name: String
    var what: String
    var fix: String
}

/** What a kind does to a visitor (telemetry-worker/src/impact.ts), in the order the kinds are shown. */
enum Impact: String, Sendable {
    /** the visitor cannot do what they came for, or gets a wrong result */
    case breaks
    /** they can, with a wait, a second try or something hard to read */
    case slows
    /** it only looks wrong */
    case cosmetic

    var rank: Int { self == .breaks ? 0 : self == .slows ? 1 : 2 }
}

enum Kinds {
    private struct Table: Sendable {
        var types: [String: KindInfo] = [:]
        var checks: [String: KindInfo] = [:]
        var actions: [String: String] = [:]
        var impacts: [String: Impact] = [:]
        /** what comes first of all (impact.ts URGENT): pages where a kind can cost money, those kinds, the checks that leave a page unusable */
        var urgentPage = ""
        var urgentKinds: [String] = []
        var urgentChecks: [String] = []
        var few = 3
        var rageFew = 5
    }

    private static let table: Table = {
        guard let url = Bundle.main.url(forResource: "kinds", withExtension: "json"), let data = try? Data(contentsOf: url) else { return Table() }
        let j = JSON(data: data)
        func infos(_ v: JSON) -> [String: KindInfo] {
            v.fields.mapValues { KindInfo(name: $0["name"].string ?? "", what: $0["what"].string ?? "", fix: $0["fix"].string ?? "") }
        }
        var t = Table(types: infos(j["types"]), checks: infos(j["checks"]), actions: j["actions"].fields.compactMapValues(\.string))
        for (k, v) in j["types"].fields.merging(j["checks"].fields, uniquingKeysWith: { a, _ in a }) {
            t.impacts[k] = v["impact"].string.flatMap(Impact.init(rawValue:))
        }
        t.urgentPage = j["urgent"]["page"].string ?? ""
        t.urgentKinds = j["urgent"]["kinds"].items.compactMap(\.string)
        t.urgentChecks = j["urgent"]["checks"].items.compactMap(\.string)
        if j["urgent"]["few"].count > 0 { t.few = j["urgent"]["few"].count }
        if j["rage_few"].count > 0 { t.rageFew = j["rage_few"].count }
        return t
    }()

    /** A kind's group. One the table does not have (a newer runtime) is `.slows`: never folded away, never first. */
    static func impact(_ key: String) -> Impact { table.impacts[key] ?? .slows }

    /** How many rage clicks in a period are one thing to fix. */
    static var rageFew: Int { table.rageFew }

    /**
     * Whether a kind comes before the others of its group (impact.ts urgent): on its three most frequent pages it can
     * cost money, it keeps failing, or it leaves the page unusable.
     */
    static func urgent(_ k: IssueKind) -> Bool {
        if k.source == .check { return table.urgentChecks.contains(k.kind) && (k.kind == "page-blank" || k.count >= table.few) }
        if k.kind == "failing", k.count >= table.few { return true }
        guard table.urgentKinds.contains(k.kind), !table.urgentPage.isEmpty else { return false }
        let routes = k.pages.map(\.route)
        return (routes.filter { $0.hasPrefix("/") } + routes.filter { !$0.hasPrefix("/") }).prefix(3).contains {
            $0.range(of: table.urgentPage, options: [.regularExpression, .caseInsensitive]) != nil
        }
    }

    private static func titled(_ key: String) -> String {
        let words = key.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ")
        return words.prefix(1).uppercased() + words.dropFirst()
    }

    /** A kind the model names (duplicate, stale, ...). */
    static func type(_ key: String) -> KindInfo {
        table.types[key] ?? KindInfo(name: key.isEmpty || key == "(unknown)" ? "Other" : titled(key), what: "", fix: "")
    }

    /** A measured check (image-broken, text-invisible, ...). */
    static func check(_ key: String) -> KindInfo {
        table.checks[key] ?? KindInfo(name: key.isEmpty ? "Other check" : titled(key), what: "", fix: "")
    }

    static func info(_ issue: Issue) -> KindInfo {
        issue.source == .check ? check(issue.kind) : type(issue.kind)
    }

    static func info(_ kind: IssueKind) -> KindInfo {
        kind.source == .check ? check(kind.kind) : type(kind.kind)
    }

    /** What the runtime did, as the dashboard names it (coalesce: "Merged a repeated request"). */
    static func action(_ key: String) -> String {
        table.actions[key] ?? titled(key)
    }

    /** The model's kinds in the dashboard's chart order, each with its colour's index. */
    static let order = ["duplicate", "stale", "failing", "slow", "conflict"]
}
