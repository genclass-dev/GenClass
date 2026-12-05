// What each kind of problem is called, what it means and how it is usually fixed: the dashboard's own words.
// Resources/kinds.json is written from packages/cli/src/kinds.mjs (TYPES, CHECKS, ACTION_NAMES), which a test keeps
// word for word equal to the dashboard page; regenerate it with apps/ios/dev/kinds.mjs when those change.
//
// Invariants:
// - Pure after the first read. A kind the table does not have keeps its own name; nothing is guessed about it.

import Foundation

struct KindInfo: Sendable, Equatable {
    var name: String
    var what: String
    var fix: String
}

enum Kinds {
    private static let table: (types: [String: KindInfo], checks: [String: KindInfo], actions: [String: String]) = {
        guard let url = Bundle.main.url(forResource: "kinds", withExtension: "json"), let data = try? Data(contentsOf: url) else { return ([:], [:], [:]) }
        let j = JSON(data: data)
        func infos(_ v: JSON) -> [String: KindInfo] {
            v.fields.mapValues { KindInfo(name: $0["name"].string ?? "", what: $0["what"].string ?? "", fix: $0["fix"].string ?? "") }
        }
        return (infos(j["types"]), infos(j["checks"]), j["actions"].fields.compactMapValues(\.string))
    }()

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
