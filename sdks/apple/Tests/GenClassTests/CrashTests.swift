// Real crashes: a small program (Sources/CrashSample) breaks in every way a program can, is started again, and what
// arrives at a collector on this machine is what a person would read.

import XCTest

final class CrashTests: XCTestCase {
  static var key: String { "gc_" + String((UUID().uuidString + UUID().uuidString).filter { $0.isLetter || $0.isNumber }.prefix(22)) }

  static var sample: URL {
    var d = Bundle(for: CrashTests.self).bundleURL
    while !FileManager.default.isExecutableFile(atPath: d.appendingPathComponent("CrashSample").path), d.pathComponents.count > 1 { d.deleteLastPathComponent() }
    return d.appendingPathComponent("CrashSample")
  }

  struct Ended { var status: Int32; var signalled: Bool; var out: String }

  @discardableResult
  static func run(_ key: String, _ c: Collector, _ args: String..., release: String = "sample@1.0+1") throws -> Ended {
    let p = Process()
    p.executableURL = sample
    p.arguments = [key, c.origin + "/api"] + args
    p.environment = ProcessInfo.processInfo.environment.merging(["RELEASE": release]) { $1 }
    let pipe = Pipe()
    p.standardOutput = pipe
    p.standardError = pipe
    try p.run()
    let late = DispatchWorkItem { if p.isRunning { kill(p.processIdentifier, SIGKILL) } }
    DispatchQueue.global().asyncAfter(deadline: .now() + 15, execute: late)
    defer { late.cancel() }
    let out = pipe.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    return Ended(status: p.terminationStatus, signalled: p.terminationReason == .uncaughtSignal, out: String(decoding: out, as: UTF8.self))
  }

  /// Breaks once, starts once more, and gives the one error that arrived.
  private func crash(_ how: String, _ signal: Int32, file: StaticString = #filePath, line: UInt = #line) throws -> (error: [String: Any], fns: [String], c: Collector) {
    let c = try Collector(), key = Self.key
    let e = try Self.run(key, c, how)
    XCTAssertTrue(e.signalled, "it still crashes", file: file, line: line)
    XCTAssertEqual(e.status, signal, "with the signal it would have had", file: file, line: line)
    XCTAssertEqual(c.all("errors").count, 0, file: file, line: line)
    try Self.run(key, c, "nothing")
    let errors = c.all("errors")
    XCTAssertEqual(errors.count, 1, file: file, line: line)
    let x = try XCTUnwrap(errors.first, file: file, line: line)
    XCTAssertEqual(x["handled"] as? Bool, false, file: file, line: line)
    XCTAssertEqual(x["level"] as? String, "fatal", file: file, line: line)
    let frames = x["frames"] as? [[String: Any]] ?? []
    // once only, and the run after it has nothing to say
    try Self.run(key, c, "nothing")
    XCTAssertEqual(c.all("errors").count, 1, file: file, line: line)
    let own = frames.filter { $0["app"] as? Bool == true }.compactMap { $0["fn"] as? String }
    return (x, own, c)
  }

  func testAMissingValue() throws {
    let (e, fns, c) = try crash("nil", SIGTRAP)
    XCTAssertEqual(e["type"] as? String, "Fatal error")
    XCTAssertEqual(e["message"] as? String, "Unexpectedly found nil while unwrapping an Optional value")
    XCTAssertEqual(fns.suffix(2), ["addCard()", "savePhoto(_:)"])
    XCTAssertEqual(e["route"] as? String, "Insurance card")
    let crumbs = e["crumbs"] as? [[String: Any]] ?? []
    XCTAssertEqual(crumbs.first?["kind"] as? String, "nav")
    XCTAssertEqual(crumbs.first?["label"] as? String, "Insurance card")
    // the session of that run, and nobody else's, ended in a crash
    let s = c.all("sessions")
    XCTAssertEqual(s.filter { $0["status"] as? String == "crashed" }.count, 1)
    XCTAssertEqual(s.first?["sid"] as? String, s.first { $0["status"] as? String == "crashed" }?["sid"] as? String)
    XCTAssertEqual(s.filter { $0["status"] as? String == "abnormal" }.count, 0)
  }

  func testAMessageLosesWhatNamesAPerson() throws {
    let (e, _, _) = try crash("fatal", SIGTRAP)
    XCTAssertEqual(e["message"] as? String, "no clinic for patient [email]")
  }

  func testAnIndexOutOfRange() throws {
    let (e, _, _) = try crash("index", SIGTRAP)
    XCTAssertEqual(e["type"] as? String, "Fatal error")
    XCTAssertEqual(e["message"] as? String, "Index out of range")
  }

  func testAnExceptionNobodyCaught() throws {
    let (e, _, _) = try crash("exception", SIGABRT)
    XCTAssertEqual(e["type"] as? String, "NSInvalidArgumentException")
    XCTAssertEqual(e["message"] as? String, "the date is missing")
    let frames = e["frames"] as? [[String: Any]] ?? []
    XCTAssertTrue(frames.contains { ($0["fn"] as? String)?.contains("NSException raise") == true })
  }

  func testMemoryThatIsNotThere() throws {
    let (e, _, _) = try crash("memory", SIGSEGV)
    XCTAssertEqual(e["type"] as? String, "Bad memory access")
  }

  func testAFunctionThatNeverStopsCallingItself() throws {
    let (e, fns, _) = try crash("overflow", SIGSEGV)
    XCTAssertEqual(e["type"] as? String, "Stack overflow")
    XCTAssertEqual(fns.last, "again(_:)")
  }

  func testAbort() throws {
    let (e, _, _) = try crash("abort", SIGABRT)
    XCTAssertEqual(e["type"] as? String, "Abort")
  }

  func testACrashOnAnotherThread() throws {
    let (e, fns, _) = try crash("thread", SIGTRAP)
    XCTAssertEqual(e["type"] as? String, "Fatal error")
    XCTAssertEqual(fns.last, "savePhoto(_:)")
  }

  func testASignalSomebodySentStillEndsTheApp() throws {
    let (e, _, _) = try crash("raise", SIGSEGV)
    XCTAssertEqual(e["type"] as? String, "Bad memory access")
  }

  func testAKilledAppIsNoCrash() throws {
    let c = try Collector(), key = Self.key
    try Self.run(key, c, "kill")
    try Self.run(key, c, "nothing")
    XCTAssertEqual(c.all("errors").count, 0)
  }

  func testACrashIsCountedForTheVersionThatCrashed() throws {
    let c = try Collector(), key = Self.key
    try Self.run(key, c, "nil", release: "sample@1.0+1")
    try Self.run(key, c, "nothing", release: "sample@1.1+2")
    let b = try XCTUnwrap(c.bodies.first { $0["errors"] != nil })
    XCTAssertEqual(b["release"] as? String, "sample@1.0+1")
  }

  func testACrashWaitsForASignal() throws {
    let c = try Collector(), key = Self.key
    try Self.run(key, c, "nil")
    c.status = 503
    try Self.run(key, c, "nothing")
    XCTAssertEqual(c.all("errors").count, 0)
    c.status = 202
    try Self.run(key, c, "nothing")
    XCTAssertEqual(c.all("errors").count, 1)
  }

  func testAnErrorTheAppCaught() throws {
    let c = try Collector(), key = Self.key
    let r = try Self.run(key, c, "handled")
    XCTAssertEqual(r.status, 0)
    let e = try XCTUnwrap(c.all("errors").first)
    XCTAssertEqual(e["type"] as? String, "BookingError")
    XCTAssertEqual(e["message"] as? String, "noSlot(id: 12)")
    XCTAssertEqual(e["handled"] as? Bool, true)
    let last = try XCTUnwrap((e["frames"] as? [[String: Any]])?.last)
    XCTAssertEqual(last["file"] as? String, "CrashSample/main.swift")
    XCTAssertGreaterThan(last["line"] as? Int ?? 0, 10)
    XCTAssertEqual(c.all("logs").first?["body"] as? String, "clinic is full")
    XCTAssertEqual(c.all("metrics").first?["value"] as? Double, 2)
    XCTAssertEqual(c.all("spans").first?["name"] as? String, "Find a time")
    XCTAssertEqual(c.all("sessions").map { $0["status"] as? String }, ["ok", "errored"])
  }

  func testAFailedRequestCarriesTheServersTraceAndNothingIsAddedToIt() throws {
    let c = try Collector(), key = Self.key
    c.app = (500, ["Server-Timing": "traceparent;desc=\"00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01\""])
    try Self.run(key, c, "request", c.origin + "/bookings/1234?name=ada")
    let e = try XCTUnwrap(c.all("errors").first)
    XCTAssertEqual(e["message"] as? String, "GET /bookings/:id answered 500")
    XCTAssertEqual(e["traceId"] as? String, "4bf92f3577b34da6a3ce929d0e0e4736")
    let s = try XCTUnwrap(c.all("spans").first)
    XCTAssertEqual((s["link"] as? [String: String])?["spanId"], "00f067aa0ba902b7")
    XCTAssertEqual((s["attrs"] as? [String: Any])?["status"] as? Int, 500)
    XCTAssertFalse(c.appHeaders.contains { $0.lowercased().hasPrefix("traceparent") || $0.lowercased().contains("genclass") })
    XCTAssertFalse(String(describing: c.bodies).contains("ada"))
  }

  func testAFrozenScreen() throws {
    let c = try Collector(), key = Self.key
    try Self.run(key, c, "hang")
    let e = try XCTUnwrap(c.all("errors").first)
    XCTAssertEqual(e["type"] as? String, "Screen froze")
    XCTAssertEqual(c.all("errors").count, 1)
    let names = (e["frames"] as? [[String: Any]] ?? []).compactMap { $0["fn"] as? String }
    XCTAssertTrue(names.contains { $0.lowercased().contains("sleep") }, "\(names)")
  }
}
