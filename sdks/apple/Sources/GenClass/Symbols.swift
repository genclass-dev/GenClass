// An address in a crash as a frame of the protocol. The app's own code goes out as a place in its build (the image, its
// UUID and how far in), which the collector turns into a function, a file and a line with the map `genclass symbols`
// made from that build. A debug build still has its names, and the system's libraries have theirs on this device.

import Foundation
import GenClassCore

struct Address {
  var at: UInt64
  var base: UInt64
  var uuid: [UInt8]
  var app: Bool
  var image: String

  /// From this process, now.
  init(_ at: UInt64) {
    self.at = at
    var im = gcc_image()
    if gcc_image_at(at, &im) {
      base = im.base
      uuid = withUnsafeBytes(of: im.uuid) { Array($0) }
      app = im.app
      image = withUnsafePointer(to: im.name) { $0.withMemoryRebound(to: CChar.self, capacity: 80) { String(cString: $0) } }
    } else {
      base = 0
      uuid = []
      app = false
      image = "?"
    }
  }

  /// From a line of a crash file: address, load address, UUID, 1 for the app's own, the image's name.
  init?(line: Substring) {
    let p = line.split(separator: " ", maxSplits: 4, omittingEmptySubsequences: false)
    guard p.count == 5, let a = UInt64(p[0], radix: 16), let b = UInt64(p[1], radix: 16), p[2].count == 32 else { return nil }
    at = a
    base = b
    uuid = stride(from: 0, to: 32, by: 2).compactMap { i in
      let s = p[2].index(p[2].startIndex, offsetBy: i)
      return UInt8(p[2][s..<p[2].index(s, offsetBy: 2)], radix: 16)
    }
    app = p[3] == "1"
    image = String(p[4])
  }

  var line: String {
    String(format: "%016llx %016llx ", at, base) + (uuid.isEmpty ? String(repeating: "0", count: 32) : uuid.map { String(format: "%02x", $0) }.joined()) + (app ? " 1 " : " 0 ") + image
  }
}

/// The images of one report, looked up once each.
final class Symbols {
  private var bases: [[UInt8]: UInt64] = [:]
  private var named: [UInt64: Bool] = [:]

  /// Where the same build is loaded in this process, 0 when it is not (the app was updated since).
  private func here(_ a: Address) -> UInt64 {
    guard a.uuid.count == 16, a.base > 0 else { return 0 }
    if let b = bases[a.uuid] { return b }
    let b = gcc_base_of(a.uuid)
    bases[a.uuid] = b
    return b
  }

  /// The frames of a stack, the caller first, as the protocol wants them. `list` has the innermost first; `exact` says
  /// its first address is the instruction itself, not one to return to. `lr` is the link register, when there is one.
  func frames(_ list: [Address], lr: Address? = nil, exact: Bool) -> (frames: [[String: Any]], debugIds: [String: String]) {
    var all = list
    if let lr, let top = all.first, usable(lr, after: top, before: all.dropFirst().first) { all.insert(lr, at: 1) }
    var ids: [String: String] = [:]
    var out: [[String: Any]] = []
    for (i, a) in all.prefix(50).enumerated() {
      // a return address is the instruction after the call: one back is the call itself
      let at = i == 0 && exact ? a.at : a.at &- 1
      guard a.base > 0, at >= a.base else { continue }
      let off = at - a.base
      let live = here(a)
      var f: [String: Any] = ["file": a.image]
      if a.app {
        f["app"] = true
        f["line"] = 1
        f["col"] = Int(off / 4) + 1
        if a.uuid.count == 16 { ids[a.image] = Symbols.uuid(a.uuid) }
        if live > 0, hasNames(live), let n = Symbols.name(live + off) {
          f["fn"] = n
        } else {
          // no name: the function's place in this build, so that two crashes in one function are one problem
          let start = live > 0 ? gcc_function_start(live, live + off) : 0
          f["fn"] = "0x" + String(start > 0 ? start - live : off & ~0xfff, radix: 16)
        }
      } else {
        guard live > 0, let n = Symbols.name(live + off) else { continue }
        f["fn"] = n
      }
      out.append(f)
    }
    return (out.reversed(), ids)
  }

  /// The link register is the caller of a function that keeps no frame; in any other it is left over from the last call
  /// that function made, so it lies inside the function itself.
  private func usable(_ lr: Address, after top: Address, before next: Address?) -> Bool {
    guard lr.base > 0, lr.at != next?.at else { return false }
    if top.base == 0 { return true }  // a jump to nowhere: only the link register knows from where
    let t = here(top), l = here(lr)
    guard t > 0, l > 0 else { return false }
    let a = gcc_function_start(t, t + (top.at - top.base)), b = gcc_function_start(l, l + (lr.at - lr.base) - 1)
    guard a > 0, b > 0, a != b else { return false }
    if let next, next.base > 0 {
      let n = here(next)
      if n > 0, gcc_function_start(n, n + (next.at - next.base) - 1) == b { return false }
    }
    return true
  }

  private func hasNames(_ base: UInt64) -> Bool {
    if let v = named[base] { return v }
    let v = gcc_has_names(base)
    named[base] = v
    return v
  }

  static func uuid(_ u: [UInt8]) -> String {
    let h = u.map { String(format: "%02x", $0) }.joined()
    var s = ""
    for (i, c) in h.enumerated() {
      if i == 8 || i == 12 || i == 16 || i == 20 { s += "-" }
      s.append(c)
    }
    return s
  }

  /// The name of the function at an address of this process, readable; nil when there is none.
  static func name(_ at: UInt64) -> String? {
    var info = Dl_info()
    guard let p = UnsafeRawPointer(bitPattern: UInt(at)), dladdr(p, &info) != 0, let s = info.dli_sname else { return nil }
    let raw = String(cString: s)
    if raw.isEmpty || raw == "<redacted>" || raw == "_mh_execute_header" { return nil }
    return String(readable(raw).prefix(100))
  }

  private typealias Demangle = @convention(c) (UnsafePointer<CChar>?, Int, UnsafeMutablePointer<CChar>?, UnsafeMutablePointer<Int>?, UInt32) -> UnsafeMutablePointer<CChar>?
  private static let demangle: Demangle? = {
    guard let p = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "swift_demangle") else { return nil }
    return unsafeBitCast(p, to: Demangle.self)
  }()

  /// `$s6Harbor9savePhoto...` as `savePhoto(_:)`, the way Apple's own tools write it.
  static func readable(_ raw: String) -> String {
    guard raw.hasPrefix("$s") || raw.hasPrefix("_$s") || raw.hasPrefix("$S"), let demangle else { return raw }
    guard let p = raw.withCString({ demangle($0, strlen($0), nil, nil, 0) }) else { return raw }
    defer { free(p) }
    return short(String(cString: p))
  }

  /// Without what the compiler says about how it made a function: `merged`, `partial apply for`, `specialization <...> of`.
  private static func plain(_ s: String) -> String {
    var s = Substring(s)
    while true {
      if let p = ["merged ", "partial apply forwarder for ", "partial apply for ", "specialized ", "outlined ", "protocol witness for "].first(where: s.hasPrefix) {
        s = s.dropFirst(p.count)
        continue
      }
      guard ["generic ", "function signature ", "generic partial ", "generic not re-abstracted "].contains(where: { s.hasPrefix($0 + "specialization ") }), let open = s.firstIndex(of: "<") else { return String(s) }
      var depth = 0, last: Character = " "
      guard
        let close = s[open...].firstIndex(where: { c in
          defer { last = c }
          if c == "<" { depth += 1 }
          if c == ">" && last != "-" { depth -= 1 }
          return depth == 0
        }), s[s.index(after: close)...].hasPrefix(" of ")
      else { return String(s) }
      s = s[s.index(close, offsetBy: 5)...]
    }
  }

  /// `closure #1 (Swift.Int) -> () in Harbor.Card.save(photo: Swift.String) -> ()` as `closure #1 in Card.save(photo:)`.
  static func short(_ whole: String) -> String {
    let s = plain(whole)
    if let r = s.range(of: " in ", options: .backwards), s.contains("closure #") || s.hasPrefix("implicit closure") {
      let head = s[..<r.lowerBound].components(separatedBy: " in ").map { part -> String in
        String(part.prefix { $0 != "(" }).trimmingCharacters(in: .whitespaces)
      }
      return head.joined(separator: " in ") + " in " + short(String(s[r.upperBound...]))
    }
    var name = "", args = "", depth = 0, angle = 0, state = 0
    for c in s {
      if state == 0 {
        if c == "<" { angle += 1 }
        if c == "(" && angle == 0 && !name.isEmpty && !name.hasSuffix(" ") {
          state = 1
          depth = 1
          continue
        }
        if angle == 0 { name.append(c) }
        if c == ">" && angle > 0 { angle -= 1 }
      } else if state == 1 {
        if "([{<".contains(c) { depth += 1 }
        if ")]}".contains(c) || (c == ">" && !args.hasSuffix("-")) { depth -= 1 }
        if depth == 0 { state = 2 } else { args.append(c) }
      }
    }
    // the module's name in front says nothing the image does not
    if let dot = name.firstIndex(of: "."), !name[..<dot].contains(" "), name.index(after: dot) < name.endIndex { name = String(name[name.index(after: dot)...]) }
    if state == 0 { return name.components(separatedBy: " : ").first ?? name }
    var labels = "", level = 0, piece = ""
    func close() {
      let t = piece.trimmingCharacters(in: .whitespaces)
      if !t.isEmpty {
        let l = t.prefix { $0.isLetter || $0.isNumber || $0 == "_" }
        labels += t.dropFirst(l.count).hasPrefix(":") && !l.isEmpty ? "\(l):" : "_:"
      }
      piece = ""
    }
    for c in args {
      if "([{<".contains(c) { level += 1 }
      if ")]}".contains(c) || (c == ">" && !piece.hasSuffix("-")) { level -= 1 }
      if c == "," && level == 0 { close() } else { piece.append(c) }
    }
    close()
    return "\(name)(\(labels))"
  }
}
