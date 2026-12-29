// Text cut down before it is written anywhere, so less leaves the device. The collector applies its own, longer list of
// patterns again (telemetry-worker/src/sentry.ts). A best effort: no pattern finds everything.

import Foundation

enum Scrub {
  private static func re(_ p: String) -> NSRegularExpression? { try? NSRegularExpression(pattern: p, options: [.caseInsensitive]) }

  private static let steps: [(NSRegularExpression?, String)] = [
    (re(#"\beyJ[A-Z0-9_-]{8,2000}\.eyJ[A-Z0-9_-]{8,2000}(?:\.[A-Z0-9_-]{0,2000})?"#), "[token]"),
    (re(#"((?:password|passwd|pwd|secret|token|api[_-]?key|(?:private|access|signing|encryption)[_-]?key|authorization|signature|credentials?|cookie|session[_-]?id)[a-z0-9_-]{0,24}["'`]?\s{0,3}[=:]\s{0,3}["'`]?)(?:(?:bearer|basic)\s{1,3})?[^\s'"`<>&,;]{1,2000}"#), "$1[hidden]"),
    (re(#"[a-z][a-z0-9+.-]{0,30}://[^\s'"`<>]{0,2000}"#), "[address]"),
    (re(#"[^\s'"`<>()@,;:=&?/\\%]{1,64}(?:@|%40)[^\s'"`<>()@,;:=&?/\\%]{1,255}\.[a-z]{2,24}"#), "[email]"),
    (re(#"/(?:Users|home|var/mobile/Containers/[A-Za-z/]{1,40}|private/var/mobile/Containers/[A-Za-z/]{1,40})/[^/\s'"`<>:]{1,64}"#), "~"),
    (re(#"\b\d{9,}\b"#), "[number]"),
  ]

  /// What the system's own errors were given, which is often what a person typed: everything in quotes, but for the
  /// method or field a message names, and what the messages below repeat without quotes.
  private static let said: [(NSRegularExpression?, String)] = [
    (re(#"(\bJSON input: ).*"#), "$1[text]"),
    (re(#"(\bat index \d+: ).*"#), "$1[text]"),
    (re(#"(\bwhile (?:compiling|executing): ).*"#), "$1[statement]"),
    (re(#"(?<!method )(?<!field )(?:"[^"]*"|\u201c[^\u201d]*\u201d|`[^`]*`|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}]))"#), "[text]"),
    // a quote that is never closed: the rest of it
    (re(#"(?<!method )(?<!field )(?:["\u201c]|(?<=: )').*"#), "[text]"),
  ]

  static func text(_ s: String, max: Int = 300) -> String {
    var t = String(s.prefix(2000)).replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\r", with: " ")
    for (r, with) in steps + said {
      guard let r else { continue }
      t = r.stringByReplacingMatches(in: t, range: NSRange(t.startIndex..., in: t), withTemplate: with)
    }
    return String(t.trimmingCharacters(in: .whitespaces).prefix(max))
  }

  static func values(_ v: [String: Any]) -> [String: Any] {
    Dictionary(v.map { (text($0.key, max: 60), $0.value is String ? text($0.value as? String ?? "", max: 200) : $0.value) }, uniquingKeysWith: { a, _ in a })
  }

  /// A path with the parts that name one thing as `:id`, without a query.
  static func route(_ path: String) -> String {
    let parts = path.split(separator: "/").prefix(12).map { p -> String in
      let s = p.removingPercentEncoding ?? String(p)
      return isId(s) ? ":id" : String(p.prefix(60))
    }
    return "/" + parts.joined(separator: "/")
  }

  /// A number, a UUID, a long mix of letters and digits, or an address: a part of a path that names one thing.
  static func isId(_ s: String) -> Bool {
    if s.contains("@") || s.count > 60 { return true }
    let digits = s.unicodeScalars.filter { $0.value >= 48 && $0.value <= 57 }.count
    if digits == 0 { return s.count >= 28 && !s.contains("-") && !s.contains("_") }
    if s.range(of: #"^v\d{1,3}(\.\d{1,3})?$"#, options: .regularExpression) != nil { return false }
    if digits == s.count { return true }
    return digits >= 3 || (s.count >= 8 && s.range(of: #"^[0-9a-fA-F-]+$"#, options: .regularExpression) != nil)
  }
}
