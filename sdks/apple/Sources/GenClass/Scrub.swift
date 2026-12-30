// Text cut down before it leaves the device: a crash's own words are written as they are, because nothing more is safe
// while an app crashes, and cut down when the next start reads them. The collector applies its own list of patterns
// again (telemetry-worker/src/sentry.ts). A best effort: no pattern finds everything. The same rules as in
// sdks/android/genclass/src/main/java/dev/genclass/Scrub.java: both kits are tested with sdks/scrub.json.

import Foundation

enum Scrub {
  private static func re(_ p: String) -> NSRegularExpression? { try? NSRegularExpression(pattern: p, options: [.caseInsensitive]) }

  private static let steps: [(NSRegularExpression?, String)] = [
    (re(#"\beyJ[A-Z0-9_-]{8,2000}\.eyJ[A-Z0-9_-]{8,2000}(?:\.[A-Z0-9_-]{0,2000})?"#), #"[token]"#),
    (re(#"((?:password|passwd|pwd|secret|token|api[ _-]?key|(?:private|access|signing|encryption)[ _-]?key|authorization|signature|credentials?|cookie|session[ _-]?id)[a-z0-9_-]{0,24}["'`]?\s{0,3}[=:]\s{0,3}["'`]?)(?:(?:bearer|basic|token|digest|apikey)\s{1,3})?[^\s'"`<>&,;]{1,2000}"#), #"$1[hidden]"#),
    // a key by itself, which has a digit; "bearer authentication" has none
    (re(#"\b(bearer\s{1,3})(?=[\w.~+/=-]{0,200}\d)[\w.~+/=-]{8,2000}"#), #"$1[hidden]"#),
    (re(#"[a-z][a-z0-9+.-]{0,30}://[^\s'"`<>]{0,2000}"#), #"[address]"#),
    (re(#"\?[^\s'"`<>?=]{1,100}=[^\s'"`<>]*"#), #"?[query]"#),
    (re(#"[^\s'"`<>()@,;:=&?/\\%]{1,64}(?:@|%40)[^\s'"`<>()@,;:=&?/\\%]{1,255}\.[a-z]{2,24}"#), #"[email]"#),
    // a file: its ending says enough. Its name may have spaces, so it runs to its ending, or to the colon after it
    (re(#"/(?:data/(?:user(?:_de)?/\d{1,4}|data)|storage/(?:emulated/\d{1,4}|[0-9A-F]{4}-[0-9A-F]{4})|sdcard|(?:private/)?var/mobile|Users|home)/[^'"`<>:(]{0,300}?(\.[a-z0-9]{1,5})(?![\w./])"#), #"~$1"#),
    (re(#"/(?:data/(?:user(?:_de)?/\d{1,4}|data)|storage/(?:emulated/\d{1,4}|[0-9A-F]{4}-[0-9A-F]{4})|sdcard|(?:private/)?var/mobile|Users|home)/(?:[^'"`<>:(]{1,300}(?=: )|[^\s'"`<>:]{1,300})"#), #"~"#),
    // the device's own address, which words about a connection may end with, and names on somebody's own network
    (re(#"(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?=:\d| \(port )|(?<=/)\d{1,3}(?:\.\d{1,3}){3}(?![\w.])|(?<=/)\[?(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?:%\w{1,20})?\]?"#), #"[ip]"#),
    (re(#"(?<![\w.-])[\w-]{1,63}(?:\.[\w-]{1,63}){0,6}\.(?:local|lan|home|internal|localdomain|home\.arpa)(?=/|:\d)"#), #"[local]"#),
    // nine digits or more, also in groups: phones, cards, insurance numbers; not a date with its time
    (re(#"(?<![\w.:-])(?!\d{4}-\d\d-\d\d(?!\d))\+?\(?\d(?:[ ()-]{0,2}\d){8,18}(?![\w:]|[.-]\w)|(?<![\w.-])\d{3}\.\d{3}\.\d{4}(?![\w.-])|\b\d{9,}\b"#), #"[number]"#),
    // what the system's own errors repeat without quotes, which is often what a person typed
    // numbers and dates that are none; all of it, because what was typed may have quotes of its own
    (re(#"(\b(?:for input string|unparseable date|invalid (?:int|long|float|double|URL host|URL port)): ).*"#), #"$1[text]"#),
    (re(#"\bText '.*' could not be parsed"#), #"Text [text] could not be parsed"#),
    // JSON, with the whole text it was reading
    (re(#"(\bat character \d+ of ).*"#), #"$1[text]"#),
    (re(#"\bValue .* of type (\S+) cannot be converted to "#), #"Value [text] of type $1 cannot be converted to "#),
    (re(#"(\bJSON input: ).*"#), #"$1[text]"#),
    (re(#"(\bbut was )(?!(?-i:BEGIN_\w+|END_\w+|NAME|STRING|NUMBER|BOOLEAN|NULL) at path ).*( at path )"#), #"$1[text]$2"#),
    // identifiers, addresses, headers, patterns, keys and enums
    (re(#"(\binvalid UUID string: ).*"#), #"$1[text]"#),
    (re(#"(\b(?:no|unknown) protocol: ).*"#), #"$1[text]"#),
    (re(#"(\b(?:at|near) index \d+:? ).*"#), #"$1[text]"#),
    (re(#"(\bno scheme was found for ).*"#), #"$1[text]"#),
    (re(#"(\bUnexpected char \S+ at \d+ in .{1,100}?value: ).*"#), #"$1[text]"#),
    (re(#"(\bDuplicate key:? ).*"#), #"$1[text]"#),
    (re(#"\bKey .* (is missing in the map|was already used)"#), #"Key [text] $1"#),
    (re(#"(\bNo enum constant [\w.$]{1,300}\.).*"#), #"$1[text]"#),
    // SQL, with what is in it
    (re(#"(\bwhile (?:compiling|executing): ).*"#), #"$1[statement]"#),
    // Android's intents: where they point to, and a component as the class it is
    (re(#"(\bdat=).*?(?= (?:act|cat|typ|flg|pkg|cmp|clip|bnds|sel)=| \(has | ?\}|$)"#), #"$1[address]"#),
    (re(#"((?:\{|cmp=|\bu\d{1,3} )[\w.]{1,200})/(\.[\w.$]{1,200})"#), #"$1$2"#),
    (re(#"((?:\{|cmp=|\bu\d{1,3} ))([\w.]{1,200})/(\2[\w.$]{1,200})"#), #"$1$3"#),
  ]

  /// Everything in quotes, in any language's, is taken for what a person typed. The first group is what stays: the
  /// method or field a message names, and a class, a library or a coding key by its name in the code. A quote that is
  /// never closed takes the rest with it.
  private static let quotes = #"(method '[^' ]+ [\w$.<>]+\([^']*\)'|field '[^' ]+ [\w$]+(?:\.[\w$]+)+'|(?:class|library|of type|\) to|CodingKeys\(stringValue:) (?:"[\w.$:<>-]+"|'[\w.$:<>-]+'))|"[^"]*"|[\u201e\u201a][^\u201c\u201d\u2018\u2019]*[\u201c\u201d\u2018\u2019]|\u201c[^\u201d]*\u201d|\u201d[^\u201d]*\u201d|\u00ab[^\u00bb]*\u00bb|\u00bb[^\u00ab]*\u00ab|\u300c[^\u300d]*\u300d|\u300e[^\u300f]*\u300f|`[^`]*`|(?<![\p{L}\p{N}])\u2018[^\u2019]*(?:(?<=\p{L})\u2019(?=\p{L})[^\u2019]*)*\u2019(?!\p{L})|(?<![\p{L}\p{N}])'[^']*(?:(?<=[\p{L}\p{N}])'(?=[\p{L}\p{N}])[^']*)*'(?![\p{L}\p{N}])|["\u201c\u201e].*|(?<=: )'.*"#
  private static let quoted = re(quotes)
  /// For a text that was cut: its last quote may have lost its end, and so may what the rules above look for the end of.
  private static let quotedCut = re(quotes + #"|[`\u00ab\u00bb\u2018\u201a\u300c\u300e].*|(?<![\p{L}\p{N}])'.*"#)
  private static let endless = re(#"(\b(?:Value |Key |but was |dat=)).*"#)
  private static let lines = re(#"[\n\r\u000b\f\u0085\u2028\u2029]"#)
  private static let secret = re(#"(?:password|passwd|pwd|secret|token|api[ _-]?key|(?:private|access|signing|encryption)[ _-]?key|authorization|signature|credentials?|cookie|session[ _-]?id)"#)
  /// An address in numbers, a name without a dot, or one of the endings networks at home and at work use.
  private static let local = re(#"^[\d.]+$|:|^[^.]+$|\.(?:local|lan|home|internal|localdomain|home\.arpa)\.?$"#)

  private static func has(_ r: NSRegularExpression?, _ s: String) -> Bool { r?.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil }

  private static func replace(_ r: NSRegularExpression?, in t: String, with: String) -> String {
    r?.stringByReplacingMatches(in: t, range: NSRange(t.startIndex..., in: t), withTemplate: with) ?? t
  }

  /// The text with everything but its quotes cut down, and whether only its beginning was looked at.
  private static func clean(_ s: String, max: Int) -> (text: String, cut: Bool) {
    // no more of it: a made-up one could take long
    var t = String(s.prefix(Swift.max(400, min(max * 3, 2000))))
    let cut = t.utf8.count < s.utf8.count
    // not half a word: half an address would not be known for one
    if cut, let end = t.lastIndex(of: " "), end > t.startIndex { t = String(t[..<end]) }
    // every end of a line there is: a rule that takes the rest would stop at one
    t = replace(lines, in: t, with: " ")
    for (r, with) in steps { t = replace(r, in: t, with: with) }
    return (t, cut)
  }

  /// What the app itself says: its log lines, screens and names.
  static func text(_ s: String, max: Int = 300) -> String {
    String(clean(s, max: max).text.trimmingCharacters(in: .whitespaces).prefix(max))
  }

  /// What an error says, without anything in quotes.
  static func message(_ s: String) -> String {
    var (t, cut) = clean(s, max: 300)
    if cut { t = replace(endless, in: t, with: "$1[text]") }
    let all = t as NSString
    var out = "", at = 0
    for m in (cut ? quotedCut : quoted)?.matches(in: t, range: NSRange(location: 0, length: all.length)) ?? [] {
      out += all.substring(with: NSRange(location: at, length: m.range.location - at))
      out += m.range(at: 1).location == NSNotFound ? "[text]" : all.substring(with: m.range)
      at = m.range.location + m.range.length
    }
    return String((out + all.substring(from: at)).trimmingCharacters(in: .whitespaces).prefix(300))
  }

  /// The computer a request went to; one on somebody's own network is often named after them.
  static func host(_ h: String?) -> String {
    guard let h, !h.isEmpty else { return "" }
    return has(local, h) ? "[local]" : String(h.lowercased().prefix(100))
  }

  /// The values the app gives with a log line or a number.
  static func values(_ v: [String: Any]) -> [String: Any] {
    Dictionary(v.map { k, x in (text(k, max: 60), has(secret, k) ? "[hidden]" : (x as? String).map { text($0, max: 200) } ?? x) }, uniquingKeysWith: { a, _ in a })
  }

  /// A path with the parts that name one thing as `:id`, without a query.
  static func route(_ path: String) -> String {
    let parts = path.split(separator: "/").prefix(12).map { p -> String in
      let s = p.removingPercentEncoding ?? String(p)
      // a part that had to be escaped was put in, and is no name of the app's own
      return s != p || p.contains(where: { "%;=".contains($0) }) || isId(s) ? ":id" : String(p.prefix(60))
    }
    return "/" + parts.joined(separator: "/")
  }

  /// Large, small and digits in turn, as nobody names a thing: `dQw4w9WgXcQ`, not `oauth2Callback`.
  private static func mixed(_ s: String) -> Bool {
    var turns = 0, was = -1, seen = 0
    for c in s.utf8 {
      let kind: Int
      switch c {
      case 48...57: kind = 1
      case 65...90: kind = 2
      case 97...122: kind = 4
      default: kind = 0
      }
      if was >= 0, kind != was { turns += 1 }
      was = kind
      seen |= kind
    }
    return seen == 7 && turns * 3 >= s.utf8.count
  }

  /// A number, a UUID, a long mix of letters and digits, or an address: a part of a path that names one thing.
  static func isId(_ s: String) -> Bool {
    if s.count > 60 || s.unicodeScalars.contains(where: { !$0.isASCII || "@+, ".unicodeScalars.contains($0) }) { return true }
    let digits = s.unicodeScalars.filter { $0.value >= 48 && $0.value <= 57 }.count
    if s.count >= 28, !s.contains("-"), !s.contains("_") { return true }
    if digits == 0 { return false }
    if s.range(of: #"^v\d{1,3}(\.\d{1,3})?$"#, options: .regularExpression) != nil { return false }
    if digits == s.count { return true }
    return digits >= 3 || (s.count >= 8 && (s.range(of: #"^[0-9a-fA-F-]+$"#, options: .regularExpression) != nil || mixed(s)))
  }
}
