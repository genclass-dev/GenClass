// What a run that ended left behind, read at the next start: its crash, a freeze the system ended, or neither.

import Foundation
import GenClassCore

struct CrashReport {
  var signal: Int32 = 0
  var code = 0
  var address: UInt64 = 0
  var ts: UInt64 = 0
  var main = false
  var exception: (name: String, why: String)?
  var infos: [String] = []
  var lr: Address?
  var frames: [Address] = []

  init?(_ text: String) {
    let lines = text.split(separator: "\n")
    guard lines.first == "GCC1" else { return nil }
    var name = ""
    for l in lines.dropFirst() {
      let i = l.firstIndex(of: " ") ?? l.endIndex
      let rest = i < l.endIndex ? l[l.index(after: i)...] : ""
      switch l[..<i] {
      case "sig":
        let p = rest.split(separator: " ")
        guard p.count == 3 else { return nil }
        signal = Int32(p[0]) ?? 0
        code = Int(p[1]) ?? 0
        address = UInt64(p[2], radix: 16) ?? 0
      case "ts": ts = UInt64(rest) ?? 0
      case "main": main = rest == "1"
      case "exn": name = String(rest)
      case "why": exception = (name, String(rest))
      case "info": infos.append(String(rest.split(separator: " ", maxSplits: 1).last ?? ""))
      case "lr": lr = Address(line: rest)
      case "f": if let a = Address(line: rest) { frames.append(a) }
      default: break
      }
    }
    if signal == 0 { return nil }
  }

  private static let swift = try? NSRegularExpression(pattern: #"^(?:(.{1,300}?):(\d{1,7}): )?(Fatal error|Assertion failed|Precondition failed)(?:: (.*))?$"#)

  /// What it is called and what it says, in words, and the place the Swift library named itself (a debug build).
  func said() -> (type: String, message: String, file: String?, line: Int?) {
    if let e = exception { return (e.name.isEmpty ? "Exception" : e.name, e.why, nil, nil) }
    for i in infos {
      let s = i.trimmingCharacters(in: .whitespaces)
      guard let m = CrashReport.swift?.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) else { continue }
      func part(_ n: Int) -> String? { Range(m.range(at: n), in: s).map { String(s[$0]) } }
      return (part(3) ?? "Fatal error", part(4) ?? "The app stopped itself", part(1), part(2).flatMap(Int.init))
    }
    switch signal {
    case SIGTRAP, SIGILL: return ("Fatal error", "A check in the app's own code failed", nil, nil)
    case SIGSEGV, SIGBUS:
      if repeats { return ("Stack overflow", "A function kept calling itself until the memory for calls ran out", nil, nil) }
      return ("Bad memory access", address < 0x1000 ? "The app used an object that does not exist" : "The app used memory that is not its own", nil, nil)
    case SIGABRT: return ("Abort", infos.first { !$0.isEmpty } ?? "The app stopped itself", nil, nil)
    case SIGFPE: return ("Arithmetic error", "The app divided by zero", nil, nil)
    default: return ("Crash", "The system stopped the app (signal \(signal))", nil, nil)
    }
  }

  /// The same few places over and over, down to the last frame that was read.
  private var repeats: Bool { frames.count >= Int(GCC_FRAMES_MAX) && Set(frames.suffix(60).map(\.at)).count <= 12 }
}

/// One run that is over: its file, and what else it left.
struct EndedRun {
  var run: gcc_run
  var crash: CrashReport?
  var hang: CrashReport?

  init?(dir: URL) {
    var r = gcc_run()
    guard gcc_run_read(dir.appendingPathComponent("run").path, &r) else { return nil }
    run = r
    // what the handler wrote is cut by bytes, and can end inside a character
    func left(_ name: String) -> CrashReport? { (try? Data(contentsOf: dir.appendingPathComponent(name))).flatMap { CrashReport(String(decoding: $0, as: UTF8.self)) } }
    crash = left("crash")
    hang = left("hang")
  }

  /// Somebody opened the app. Started in the background it is no visit, however it ended; when it crashed as it opened,
  /// nothing had said yet which of the two it was, and the second is by far the rarer.
  var visited: Bool { run.visited != 0 || (crash.map { $0.ts < run.started + 5000 } ?? false) }
  var sid: String { withUnsafePointer(to: run) { String(cString: gcc_run_sid($0)) } }
  var release: String { withUnsafePointer(to: run) { String(cString: gcc_run_release($0)) } }
  var environment: String { withUnsafePointer(to: run) { String(cString: gcc_run_environment($0)) } }
  var os: String { withUnsafePointer(to: run) { String(cString: gcc_run_os($0)) } }
  var screen: String { withUnsafePointer(to: run) { String(cString: gcc_run_screen($0)) } }

  static let kinds: [UInt8: String] = [1: "nav", 2: "click", 3: "input", 4: "request", 5: "log", 6: "error", 7: "other"]

  static func crumbs(_ run: UnsafePointer<gcc_run>, before ts: UInt64) -> [[String: Any]] {
    (0..<UInt32(GCC_CRUMBS_MAX)).compactMap { i in
      guard let c = gcc_run_crumb_at(run, i), let kind = kinds[c.pointee.kind] else { return nil }
      var o: [String: Any] = ["ago": Int(ts > c.pointee.ts ? ts - c.pointee.ts : 0), "kind": kind, "label": String(cString: gcc_crumb_label(c))]
      if c.pointee.status > 0 { o["status"] = Int(c.pointee.status) }
      if c.pointee.ms != UInt32.max { o["ms"] = Int(c.pointee.ms) }
      return o
    }
  }

  /// How it ended, and the error to report for it, if there is one. `release`, `os` and `boot` are of now: a run that
  /// just stopped is only the system's doing when the app was not updated and the device not restarted in between.
  func ending(release now: String, os nowOs: String, boot: UInt64) -> (status: String?, error: [String: Any]?) {
    let symbols = Symbols()
    func error(_ type: String, _ message: String, _ c: CrashReport?, ts: UInt64, exact: Bool) -> [String: Any] {
      var e: [String: Any] = ["type": Scrub.text(type, max: 60), "message": Scrub.message(message), "level": "fatal", "handled": false, "ts": ts, "first": true]
      if let c {
        let (f, ids) = symbols.frames(c.frames, lr: c.lr, exact: exact)
        e["frames"] = f
        if !ids.isEmpty { e["debugIds"] = ids }
      }
      if !screen.isEmpty { e["route"] = screen }
      let crumbs = withUnsafePointer(to: run) { EndedRun.crumbs($0, before: ts) }
      if !crumbs.isEmpty { e["crumbs"] = crumbs }
      return e
    }
    if let c = crash {
      let s = c.said()
      var e = error(s.type, s.message, c, ts: c.ts, exact: c.exception == nil)
      // a debug build says the line itself; the innermost frame of the app's own code is where it was
      if let file = s.file, let line = s.line, var f = e["frames"] as? [[String: Any]], let i = f.lastIndex(where: { $0["app"] as? Bool == true }) {
        f[i]["file"] = file
        f[i]["line"] = line
        f[i]["col"] = nil
        e["frames"] = f
      }
      return ("crashed", e)
    }
    guard run.ended == 0, run.active != 0, run.debugger == 0 else { return (nil, nil) }
    guard release == now, os == nowOs, run.boot == 0 || boot == 0 || (run.boot > boot ? run.boot - boot : boot - run.boot) < 5 else { return (nil, nil) }
    let at = max(run.beat, run.started)
    if let h = hang { return ("abnormal", error("App freeze", "The screen froze and the system closed the app", h, ts: max(at, h.ts), exact: true)) }
    if run.mem_warned > 0, at >= run.mem_warned, at - run.mem_warned < 60_000 {
      return ("abnormal", error("Out of memory", "The system closed the app while memory was short", nil, ts: at, exact: true))
    }
    #if os(macOS)
      // an app that allows sudden termination is ended without a word when it is quit
      return (nil, nil)
    #else
      return ("abnormal", nil)
    #endif
  }
}
