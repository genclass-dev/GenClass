// The running client: what is recorded waits here, is written to a file, and is sent.
//
// Invariants:
// - All state is used on `q`, a serial queue in the background, except the run's file, whose writes are locked in C.
//   The app's own threads only hand work over; they never wait for it. One exception: when the last run crashed within
//   10 seconds of its start, `start` waits up to 2 seconds for that report to leave, because an app that crashes while
//   it starts would otherwise never get to send it.
// - Records are written to a file before they are sent and the file goes when the collector has them, so a crash report
//   survives a phone with no signal. What waits to be sent is in the run's own folder within 2 seconds, for a crash that
//   comes before it is: the next start sends it.

import Foundation
import GenClassCore

let VERSION = "0.1.0"

struct Span: Sendable {
  var traceId: String
  var spanId: String
  var parentId: String?
  var sampled: Bool
  var name: String
  var start: Double
  @TaskLocal static var current: Span?

  static func hex(_ bytes: Int) -> String { (0..<bytes).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined() }
}

func nowMs() -> UInt64 { UInt64(Date().timeIntervalSince1970 * 1000) }

final class Client: @unchecked Sendable {
  private static let lock = NSLock()
  private static var current: Client?
  static var shared: Client? {
    lock.lock()
    defer { lock.unlock() }
    return current
  }

  let options: GenClass.Options
  let release: String
  /// Set before anything is sent; on q after the start.
  private(set) var environment: String
  let service: String
  let run: UnsafeMutablePointer<gcc_run>
  let dir: URL
  private let runDir: URL
  private let lockFd: Int32
  private let q = DispatchQueue(label: "dev.genclass.client", qos: .utility)
  private let transport: Transport
  private var hangs: Hangs?

  // on q
  private var errors: [[String: Any]] = []
  private var spans: [[String: Any]] = []
  private var logs: [[String: Any]] = []
  private var metrics: [String: [String: Any]] = [:]
  private var sessions: [[String: Any]] = []
  private var flushing: DispatchWorkItem?
  private var flushAt = DispatchTime.distantFuture
  private var failed: [String: UInt64] = [:]
  private var leftAt: UInt64 = 0
  private var visited = false
  private var saving = false
  private var unkept = false
  /// `stop` was called, and what was waiting then has been handed on: nothing goes out any more.
  private var stopped = false
  private var told: [String: (minute: UInt64, count: Int)] = [:]
  private let toldLock = NSLock()

  /// Whether this program has screens, which come and go: an app, not an extension's or a command's own process.
  #if canImport(UIKit)
    static let hasScreens = true
  #else
    static let hasScreens = Bundle.main.bundlePath.hasSuffix(".app")
  #endif

  /// A folder of ours, readable also while the device is locked: an app that keeps everything from then would have its
  /// run's file, which is in memory, taken away under it.
  static func folder(_ u: URL) {
    try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
    #if os(iOS) || os(tvOS) || os(visionOS)
      try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: u.path)
    #endif
  }

  // ---- starting and stopping

  static func start(key: String?, options: GenClass.Options) {
    guard let key, key.range(of: "^gc_[A-Za-z0-9]{22}$", options: .regularExpression) != nil else {
      print("GenClass: no project key, so nothing is recorded. Pass it as GenClass.start(key: \"gc_...\").")
      return
    }
    let from = DispatchTime.now().uptimeNanoseconds
    // Xcode's canvas starts the app for every keystroke
    if ProcessInfo.processInfo.environment["XCODE_RUNNING_FOR_PREVIEWS"] == "1" { return }
    lock.lock()
    guard current == nil, let c = Client(key: key, options: options) else {
      lock.unlock()
      return
    }
    current = c
    lock.unlock()
    // outside the lock: what this installs asks for `shared` itself
    c.begin(from: from)
  }

  static func stop() {
    lock.lock()
    let c = current
    current = nil
    lock.unlock()
    c?.end()
  }

  private init?(key: String, options: GenClass.Options) {
    self.options = options
    let info = Bundle.main.infoDictionary ?? [:]
    let name = (info["CFBundleName"] as? String) ?? ProcessInfo.processInfo.processName
    let version = (info["CFBundleShortVersionString"] as? String) ?? "0"
    let build = info["CFBundleVersion"] as? String
    // the same product can be an app for Android too, with the same name and version
    release = options.release ?? "\(name) \(Client.system)@\(version)" + (build.map { "+\($0)" } ?? "")
    environment = options.environment ?? Client.buildName
    service = options.service ?? (info["CFBundleDisplayName"] as? String) ?? name
    #if os(tvOS)
      let place = FileManager.SearchPathDirectory.cachesDirectory
    #else
      let place = FileManager.SearchPathDirectory.applicationSupportDirectory
    #endif
    guard let root = FileManager.default.urls(for: place, in: .userDomainMask).first else { return nil }
    dir = root.appendingPathComponent("dev.genclass/\(Bundle.main.bundleIdentifier ?? name)/\(key.suffix(8))", isDirectory: true)
    let sid = Span.hex(16)
    runDir = dir.appendingPathComponent("runs/\(sid)", isDirectory: true)
    Client.folder(runDir)
    lockFd = gcc_lock(runDir.appendingPathComponent("lock").path)
    guard lockFd >= 0, let r = gcc_run_open(runDir.appendingPathComponent("run").path) else { return nil }
    run = r
    r.pointee.started = nowMs()
    r.pointee.beat = r.pointee.started
    r.pointee.boot = gcc_boot_time()
    r.pointee.debugger = gcc_debugged() ? 1 : 0
    gcc_run_set_sid(r, sid)
    gcc_run_set_release(r, release)
    gcc_run_set_environment(r, environment)
    gcc_run_set_os(r, Client.os)
    transport = Transport(key: key, endpoint: options.endpoint, dir: dir.appendingPathComponent("queue", isDirectory: true), debug: options.debug)
  }

  private func begin(from: UInt64) {
    if Thread.isMainThread { gcc_main_set() }
    gcc_images_start()
    if options.crashes {
      if !gcc_crash_install(runDir.appendingPathComponent("crash").path) { say("crash reports are off: their file cannot be opened") }
      Exceptions.install()
    }
    let sid = String(cString: gcc_run_sid(run))
    let sent = DispatchSemaphore(value: 0)
    var early = false
    // looking for a crash just after the last start is only names and sizes of files; reading it is done on q
    if let last = lastRuns().first, let r = EndedRun(dir: last), let c = r.crash, c.ts >= r.run.started, c.ts - r.run.started < 10_000 { early = true }
    q.async { [self] in
      // the patterns are made here and not by the first screen: that takes milliseconds
      _ = Scrub.message("")
      // nothing of ours goes into the person's backup
      var top = dir.deletingLastPathComponent().deletingLastPathComponent(), v = URLResourceValues()
      v.isExcludedFromBackup = true
      try? top.setResourceValues(v)
      // asking for the receipt takes milliseconds, so it is not done while the app opens
      if options.environment == nil, environment == "production", Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt" {
        environment = "testflight"
        gcc_run_set_environment(run, environment)
      }
      // making a session to look at takes 10 ms: what the app asks for in its first moments is not timed
      if options.requests { Requests.install() }
      collectEnded()
      // a start for a push message in the background is no visit: that one begins when the app is first on screen
      #if !canImport(UIKit)
        visit(sid)
      #endif
      take()
      // how the last run ended goes first and alone: the app's start may be waiting for it
      transport.send(ended: true) { _ in
        sent.signal()
        self.q.async { self.flush() }
      }
    }
    atexit { Client.shared?.run.pointee.ended = 1 }
    Lifecycle.install()
    if options.freezeSeconds > 0, Thread.isMainThread {
      hangs = Hangs(seconds: options.freezeSeconds, file: runDir.appendingPathComponent("hang"))
      if !Client.hasScreens { hangs?.resume() }
    }
    if early { _ = sent.wait(timeout: .now() + 2) }
    say("started in \((DispatchTime.now().uptimeNanoseconds - from) / 1000) us, \(release), \(environment)")
  }

  private func visit(_ sid: String) {
    if visited { return }
    visited = true
    run.pointee.visited = 1
    sessions.append(["sid": sid, "status": run.pointee.errored != 0 ? "errored" : "ok", "ts": nowMs()])
  }

  private func end() {
    hangs?.stop()
    gcc_crash_uninstall()
    run.pointee.ended = 1
    q.async { [self] in
      flush()
      stopped = true
      gcc_unlock(lockFd)
      try? FileManager.default.removeItem(at: runDir)
    }
  }

  func say(_ s: String) { if options.debug { print("GenClass: \(s)") } }

  // ---- runs that are over

  private func lastRuns() -> [URL] {
    let all = (try? FileManager.default.contentsOfDirectory(at: dir.appendingPathComponent("runs"), includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
    func when(_ u: URL) -> Date { (try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
    return all.filter { $0.lastPathComponent != runDir.lastPathComponent }.sorted { when($0) > when($1) }
  }

  private func collectEnded() {
    for (i, d) in lastRuns().enumerated() {
      // a lock that can be taken belongs to nobody: that process is gone
      let fd = gcc_lock(d.appendingPathComponent("lock").path)
      guard fd >= 0 else { continue }
      // what cannot be written down now, because the device is full or locked, stays for the next start
      var done = transport.adopt(d.appendingPathComponent("waiting.gz"))
      if done, i < 10, let e = EndedRun(dir: d) {
        let how = e.ending(release: release, os: Client.os, boot: run.pointee.boot)
        var body = head(release: e.release, environment: e.environment)
        if let x = how.error { body["errors"] = [x] }
        if let s = how.status, e.visited { body["sessions"] = [["sid": e.sid, "status": s, "ts": e.crash?.ts ?? max(e.run.beat, e.run.started)] as [String: Any]] }
        if body["errors"] != nil || body["sessions"] != nil { done = transport.keep(body, end: how.error != nil) }
        if let x = how.error { say("the last run ended with: \(x["type"] ?? ""), \(x["message"] ?? "")") }
      }
      if done { try? FileManager.default.removeItem(at: d) }
      gcc_unlock(fd)
    }
  }

  // ---- what is recorded

  private func head(release: String, environment: String) -> [String: Any] {
    ["schema": "genclass-ingest/1", "source": "other", "sdk": "genclass-apple/\(VERSION)", "service": service, "release": release, "environment": environment, "platform": Client.platform]
  }

  func crumb(_ kind: Int, _ label: String, status: Int = 0, ms: Double? = nil) {
    let t = Scrub.text(label, max: 110)
    gcc_run_crumb(run, UInt8(kind), t, UInt16(clamping: status), ms.map { $0.isFinite ? UInt32(max(0, min($0, 4e9))) : UInt32.max } ?? UInt32.max, nowMs())
  }

  func screen(_ name: String) {
    let n = Scrub.text(name, max: 60)
    if n.isEmpty || n == String(cString: gcc_run_screen(run)) { return }
    gcc_run_set_screen(run, n)
    crumb(GCC_NAV, n)
  }

  /// The same place for the eleventh time this minute: looked at no further.
  private func enough(_ place: String) -> Bool {
    let minute = gcc_awake() / 60_000_000_000
    toldLock.lock()
    defer { toldLock.unlock() }
    if told[place]?.minute != minute {
      if told.count > 200 { told = [:] }
      told[place] = (minute, 0)
    }
    told[place]?.count += 1
    return (told[place]?.count ?? 0) > 10
  }

  func report(_ error: any Error, level: GenClass.Level, frames: [UInt64], file: String, line: Int, function: String) {
    if enough("\(Swift.type(of: error)) \(file):\(line)") { return }
    let ns = error as NSError
    let swift = !(type(of: error) is NSError.Type)
    let type = swift ? String(describing: Swift.type(of: error)) : ns.domain
    let message = error is LocalizedError || !swift ? "\(ns.localizedDescription)\(swift ? "" : " (\(ns.code))")" : String(describing: error)
    var e: [String: Any] = ["type": Scrub.text(type, max: 60), "level": level.rawValue, "handled": true]
    let at = frames.map(Address.init)
    add(e: &e) { e in
      // not on the app's thread: a long text takes milliseconds
      e["message"] = Scrub.message(message)
      var (f, ids) = Symbols().frames(at, exact: false)
      // the place Swift told us, instead of an address
      let here: [String: Any] = ["fn": function, "file": file, "line": line, "app": true]
      if f.isEmpty { f = [here] } else { f[f.count - 1] = here }
      if !f.contains(where: { ($0["file"] as? String).map { ids[$0] != nil } ?? false }) { ids = [:] }
      e["frames"] = f
      if !ids.isEmpty { e["debugIds"] = ids }
    }
    crumb(GCC_ERROR, type)
  }

  /// Fills in what every error has and queues it.
  func add(e: inout [String: Any], _ more: @escaping (inout [String: Any]) -> Void = { _ in }) {
    let ts = nowMs()
    e["ts"] = e["ts"] ?? ts
    let screen = String(cString: gcc_run_screen(run))
    if e["route"] == nil, !screen.isEmpty { e["route"] = screen }
    let crumbs = EndedRun.crumbs(run, before: ts)
    if !crumbs.isEmpty { e["crumbs"] = crumbs }
    if e["traceId"] == nil, let s = Span.current {
      e["traceId"] = s.traceId
      e["spanId"] = s.spanId
    }
    let made = e
    q.async { [self] in
      guard errors.count < 20 else { return }
      var e = made
      more(&e)
      if run.pointee.errored == 0 {
        run.pointee.errored = 1
        e["first"] = true
        if visited { sessions.append(["sid": String(cString: gcc_run_sid(run)), "status": "errored", "ts": ts]) }
      }
      errors.append(e)
      flush(within: 1)
    }
  }

  func log(_ message: String, level: GenClass.Level, values: [String: Any]) {
    var attrs: [String: Any] = [:]
    for (k, v) in values.prefix(16) {
      switch v {
      case let b as Bool: attrs[k] = b
      // one that is no number cannot be sent, and would keep everything else from being sent
      case let n as NSNumber: attrs[k] = n.doubleValue.isFinite ? n : n.stringValue
      default: attrs[k] = String(String(describing: v).prefix(2000))
      }
    }
    var o: [String: Any] = ["ts": nowMs(), "level": level.rawValue, "body": ""]
    if let s = Span.current {
      o["traceId"] = s.traceId
      o["spanId"] = s.spanId
    }
    if level == .error || level == .fatal || level == .warning { crumb(GCC_LOG, message) }
    let line = o
    q.async { [self] in
      guard logs.count < 500 else { return }
      // cleaned here, on no thread of the app's: an app may log or count in the middle of its busiest work
      var l = line
      l["body"] = Scrub.text(message, max: 1000)
      l["attrs"] = Scrub.values(attrs)
      logs.append(l)
      flush(within: 30)
    }
  }

  func metric(_ name: String, type: String, value: Double, unit: String?, tags: [String: String]) {
    guard value.isFinite else { return }
    let key = "\(type) \(name) \(unit ?? "") \(tags.sorted { $0.key < $1.key })"
    let ts = nowMs()
    q.async { [self] in
      if metrics[key] == nil, metrics.count >= 500 { return }
      var m = metrics[key] ?? ["name": Scrub.text(name, max: 100), "type": type, "value": 0.0, "tags": Scrub.values(tags)]
      if let unit { m["unit"] = unit }
      m["value"] = type == "counter" ? (m["value"] as? Double ?? 0) + value : value
      m["ts"] = ts
      metrics[key] = m
      flush(within: 30)
    }
  }

  // ---- time

  func begin(_ name: String) -> Span {
    let up = Span.current
    return Span(
      traceId: up?.traceId ?? Span.hex(16), spanId: Span.hex(8), parentId: up?.spanId,
      sampled: up?.sampled ?? (Double.random(in: 0..<1) < options.sampleRate), name: name, start: Date().timeIntervalSince1970 * 1000)
  }

  func end(_ s: Span, ok: Bool, kind: String = "internal", op: String = "function", attrs: [String: Any] = [:], link: [String: String]? = nil, ms: Double? = nil) {
    guard s.sampled else { return }
    var o: [String: Any] = [
      "traceId": s.traceId, "spanId": s.spanId, "name": s.name, "kind": kind, "op": op, "start": s.start,
      "ms": max(0, ms ?? Date().timeIntervalSince1970 * 1000 - s.start), "status": ok ? "ok" : "error", "service": service,
    ]
    if let p = s.parentId { o["parentId"] = p }
    if !attrs.isEmpty { o["attrs"] = attrs }
    if let link { o["link"] = link }
    let made = o
    q.async { [self] in
      var span = made
      span["name"] = Scrub.text(s.name, max: 100)
      if spans.count < 500 { spans.append(span) }
      flush(within: 30)
    }
  }

  /// A request the app made with URLSession, when it is over.
  func request(_ method: String, _ url: URL, status: Int, error: (any Error)?, ms: Double, server: (trace: String, span: String)?) {
    // the app may have measured it itself: a time that is none cannot be sent
    guard ms.isFinite else { return }
    let route = Scrub.route(URLComponents(url: url, resolvingAgainstBaseURL: true)?.percentEncodedPath ?? url.path)
    let what = "\(method) \(route)"
    crumb(GCC_REQUEST, what, status: status, ms: ms)
    var s = begin(what)
    s.start = Date().timeIntervalSince1970 * 1000 - ms
    var attrs: [String: Any] = ["method": method, "route": route, "host": Scrub.host(url.host)]
    if status > 0 { attrs["status"] = status }
    let link = server.map { ["traceId": $0.trace, "spanId": $0.span] }
    end(s, ok: error == nil && status < 500, kind: "client", op: "http", attrs: attrs, link: link, ms: ms)
    guard status >= 500 else { return }
    let ts = nowMs()
    var e: [String: Any] = [
      "type": "RequestFailed", "message": "\(what) answered \(status)", "level": "error", "handled": true, "ts": ts,
      "fingerprint": ["RequestFailed", what, Scrub.host(url.host)],
      // the place it failed is the request itself
      "frames": [["fn": what, "app": true] as [String: Any]],
    ]
    // the server's own error is in this trace, when it runs GenClass too: the two are shown as one story
    if let server {
      e["traceId"] = server.trace
      e["spanId"] = server.span
    }
    let made = e
    q.async { [self] in
      // one a minute for each kind of request
      if let last = failed[what], ts - last < 60_000 { return }
      if failed.count > 200 { failed = [:] }
      failed[what] = ts
      var e = made
      add(e: &e)
    }
  }

  // ---- the app comes and goes

  func active() {
    run.pointee.active = 1
    run.pointee.beat = nowMs()
    hangs?.resume()
    let sid = String(cString: gcc_run_sid(run))
    q.async { [self] in
      visit(sid)
      // back after half an hour is a new session
      if leftAt > 0, nowMs() - leftAt > 30 * 60_000 {
        let sid = Span.hex(16)
        gcc_run_set_sid(run, sid)
        run.pointee.errored = 0
        sessions.append(["sid": sid, "status": "ok", "ts": nowMs()])
      }
      leftAt = 0
      transport.opened()
      flush(within: 1)
    }
  }

  func inactive() {
    run.pointee.active = 0
    run.pointee.beat = nowMs()
    hangs?.pause()
  }

  /// A Mac app behind others: still on screen, but nobody waits for it.
  func unwatched() {
    run.pointee.beat = nowMs()
    hangs?.pause()
  }

  func background() {
    inactive()
    let ts = nowMs()
    q.async { [self] in
      leftAt = ts
      #if os(iOS) || os(tvOS) || os(visionOS)
        // the system gives a few seconds to finish; what is not sent by then stays in its file
        ProcessInfo.processInfo.performExpiringActivity(withReason: "GenClass sends what it holds") { [weak self] expired in
          guard !expired, let self else { return }
          let done = DispatchSemaphore(value: 0)
          q.async { self.flush { done.signal() } }
          _ = done.wait(timeout: .now() + 5)
        }
      #else
        flush()
      #endif
    }
  }

  /// The app is being quit: what waits is written to its file before it is.
  func quit() {
    run.pointee.ended = 1
    let done = DispatchSemaphore(value: 0)
    q.async { [self] in
      take()
      done.signal()
    }
    _ = done.wait(timeout: .now() + 1)
  }

  func beat() { run.pointee.beat = nowMs() }
  func memoryWarning() {
    run.pointee.mem_warned = nowMs()
    crumb(GCC_OTHER, "memory warning")
  }

  // ---- sending (on q)

  private func flush(within seconds: Double) {
    // a piece of work that began before `stop` can end long after it
    if stopped { return }
    if !saving {
      saving = true
      q.asyncAfter(deadline: .now() + 2) { [self] in
        saving = false
        if let b = body(), let z = Transport.zip(b) { try? z.write(to: saved, options: Transport.writing) }
      }
    }
    let at = DispatchTime.now() + seconds
    if flushing != nil, flushAt <= at { return }
    flushing?.cancel()
    let w = DispatchWorkItem { [weak self] in self?.flush() }
    flushing = w
    flushAt = at
    q.asyncAfter(deadline: at, execute: w)
  }

  private var saved: URL { runDir.appendingPathComponent("waiting.gz") }

  /// Everything that waits; nil when nothing does.
  private func body() -> [String: Any]? {
    if errors.isEmpty && spans.isEmpty && logs.isEmpty && metrics.isEmpty && sessions.isEmpty { return nil }
    var body = head(release: release, environment: environment)
    if !errors.isEmpty { body["errors"] = errors }
    if !spans.isEmpty { body["spans"] = spans }
    if !logs.isEmpty { body["logs"] = logs }
    if !metrics.isEmpty { body["metrics"] = Array(metrics.values) }
    if !sessions.isEmpty { body["sessions"] = Array(sessions.prefix(50)) }
    return body
  }

  /// Puts what waits with the files to send.
  private func take() {
    unkept = false
    guard let b = body() else { return }
    guard transport.keep(b) else {
      unkept = true
      return
    }
    try? FileManager.default.removeItem(at: saved)
    (errors, spans, logs, metrics, sessions) = ([], [], [], [:], [])
  }

  private func flush(done: @escaping @Sendable () -> Void = {}) {
    flushing?.cancel()
    flushing = nil
    take()
    transport.send { [weak self] wait in
      done()
      guard wait > 0, let self else { return }
      // while nobody uses the app, what could not be sent waits in its file: trying costs the battery
      q.async { if !Client.hasScreens || self.run.pointee.active != 0 { self.flush(within: max(1, wait)) } }
    }
    // no room for it: what was sent just now may have made some
    if unkept { flush(within: 60) }
  }

  // ---- what this is

  private static var buildName: String {
    #if DEBUG
      return "development"
    #else
      return "production"
    #endif
  }
  static let os: String = {
    // straight from the kernel: ProcessInfo takes a millisecond the first time
    var s = [CChar](repeating: 0, count: 32), n = 31
    guard sysctlbyname("kern.osproductversion", &s, &n, nil, 0) == 0 else { return platform }
    return "\(platform) \(String(cString: s))"
  }()
  static var system: String {
    #if os(iOS)
      return "iOS"
    #elseif os(tvOS)
      return "tvOS"
    #elseif os(visionOS)
      return "visionOS"
    #else
      return "macOS"
    #endif
  }

  static var platform: String {
    #if os(iOS)
      return "ios"
    #elseif os(tvOS)
      return "tvos"
    #elseif os(visionOS)
      return "visionos"
    #else
      return "macos"
    #endif
  }
}
