// Real crashes: a small program (Sources/CrashSample) breaks in every way a program can, is started again, and what
// arrives at a collector on this machine is what a person would read.

import XCTest

@testable import GenClass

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

  func testAReportIsNotSentAfterAnAddressTheAppNeverNamed() throws {
    let c = try Collector(), other = try Collector(), key = Self.key
    try Self.run(key, c, "nil")
    (c.status, c.moved) = (307, other.origin + "/api/v1/ingest")
    try Self.run(key, c, "nothing")
    XCTAssertEqual(other.bodies.count, 0)
    (c.status, c.moved) = (202, nil)
    try Self.run(key, c, "nothing")
    XCTAssertEqual(c.all("errors").count, 1)
  }

  func testNothingAPersonTypedArrives() throws {
    let c = try Collector()
    try Self.run(Self.key, c, "typed")
    // the number is the error's own code
    XCTAssertEqual(c.all("errors").first?["message"] as? String, "Could not book [text] for [text] (4)")
    let l = try XCTUnwrap(c.all("logs").first), all = String(describing: c.bodies)
    XCTAssertEqual(l["body"] as? String, "called [number]")
    XCTAssertEqual((l["attrs"] as? [String: Any])?["password"] as? String, "[hidden]")
    for x in ["Mara", "mara", "Brien", "0199", "hunter"] { XCTAssertFalse(all.contains(x), x) }
  }

  func testALongReasonInAnyLanguage() throws {
    let (e, _, _) = try crash("long", SIGTRAP)
    XCTAssertTrue((e["message"] as? String)?.hasPrefix("予約が見つかりません。") == true)
  }

  func testWhatWaitedArrivesAfterACrash() throws {
    let (_, _, c) = try crash("waiting", SIGTRAP)
    XCTAssertEqual(c.all("logs").compactMap { $0["body"] as? String }, ["chose a time"])
  }

  func testAnErrorInALoopIsSentAFewTimes() throws {
    let c = try Collector()
    try Self.run(Self.key, c, "loop")
    // ten a minute, and a minute may end in between
    XCTAssertTrue([10, 20].contains(c.all("errors").count), "\(c.all("errors").count)")
  }

  func testAFilmKeptForLaterIsLeftAlone() throws {
    let c = try Collector()
    let r = try Self.run(Self.key, c, "video", c.origin + "/film.m3u8")
    XCTAssertEqual(r.status, 0, r.out)
    XCTAssertFalse(r.signalled, r.out)
    XCTAssertTrue(r.out.contains("task 3"), "a real download began and ended: \(r.out)")
  }

  func testWaitsLongerEachTime() {
    XCTAssertTrue((30...35).contains(Transport.wait(0, 0)))
    XCTAssertTrue((120...125).contains(Transport.wait(2, 60)))
    XCTAssertTrue((300...305).contains(Transport.wait(0, 300)))
    XCTAssertTrue((3600...3605).contains(Transport.wait(50, 9e9)))
    XCTAssertTrue((30...35).contains(Transport.wait(0, .nan)))
  }

  func testTheEndOfARunIsKeptWhenOthersHaveToGo() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: dir) }
    // nobody listens there
    let t = Transport(key: "gc_x", endpoint: URL(string: "http://127.0.0.1:9/api")!, dir: dir, debug: false)
    t.keep(["errors": ["the crash"]], end: true)
    for i in 0..<60 { t.keep(["logs": [i]]) }
    let tried = expectation(description: "tried")
    t.send { wait in
      XCTAssertGreaterThan(wait, 0)
      tried.fulfill()
    }
    wait(for: [tried], timeout: 10)
    let left = try FileManager.default.contentsOfDirectory(atPath: dir.path).filter { $0.hasSuffix(".gz") }
    XCTAssertEqual(left.count, 40)
    XCTAssertEqual(left.filter { $0.hasSuffix("-end.gz") }.count, 1)
  }

  func testTwoThatSendAtOnceSendEachFileOnce() throws {
    let c = try Collector(), dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: dir) }
    let both = (0..<2).map { _ in Transport(key: "gc_x", endpoint: URL(string: c.origin + "/api")!, dir: dir, debug: false) }
    for i in 0..<20 { XCTAssertTrue(both[0].keep(["logs": [["n": i]]])) }
    let over = both.map { t in
      let e = expectation(description: "over")
      t.send { _ in e.fulfill() }
      return e
    }
    wait(for: over, timeout: 10)
    XCTAssertEqual(c.all("logs").compactMap { $0["n"] as? Int }.sorted(), Array(0..<20))
  }

  func testWhatCannotBeWrittenDownIsNotThrownAway() throws {
    let c = try Collector(), key = Self.key
    XCTAssertTrue(try Self.run(key, c, "nil").signalled)
    let all = try XCTUnwrap(FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first).appendingPathComponent("dev.genclass")
    let own = try XCTUnwrap(FileManager.default.contentsOfDirectory(at: all, includingPropertiesForKeys: nil).map { $0.appendingPathComponent(String(key.suffix(8))) }.first { FileManager.default.fileExists(atPath: $0.path) })
    let queue = own.appendingPathComponent("queue").path
    try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: queue)
    try Self.run(key, c, "nothing")
    try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: queue)
    XCTAssertEqual(c.all("errors").count, 0)
    try Self.run(key, c, "nothing")
    XCTAssertEqual(c.all("errors").compactMap { $0["type"] as? String }, ["Fatal error"])
  }

  func testOddTimesAndAStartAfterAStop() throws {
    let c = try Collector()
    let r = try Self.run(Self.key, c, "odd")
    XCTAssertEqual(r.status, 0, r.out)
    XCTAssertFalse(r.signalled, r.out)
    XCTAssertEqual(c.all("logs").compactMap { $0["body"] as? String }, ["started again"])
    // the two that are times, and nothing that ended after the stop
    XCTAssertEqual(c.all("spans").compactMap { $0["name"] as? String }, ["GET /times", "GET /times"])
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
