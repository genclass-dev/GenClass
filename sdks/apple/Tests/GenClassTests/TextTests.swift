import XCTest

@testable import GenClass

final class TextTests: XCTestCase {
  func testNamesReadTheWayApplesToolsWriteThem() {
    XCTAssertEqual(Symbols.short("app.savePhoto(app.Card) -> Swift.Int"), "savePhoto(_:)")
    XCTAssertEqual(Symbols.short("Harbor.Card.save(photo: Swift.String, Swift.Int) throws -> ()"), "Card.save(photo:_:)")
    XCTAssertEqual(Symbols.short("closure #1 (Swift.Int) -> () in Harbor.Card.save(photo: Swift.String) -> ()"), "closure #1 in Card.save(photo:)")
    XCTAssertEqual(Symbols.short("Harbor.run() -> ()"), "run()")
    XCTAssertEqual(Symbols.short("merged generic specialization <Swift.Array<Swift.Int>, (A) -> B> of Harbor.pick(_: A) -> B"), "pick(_:)")
    XCTAssertEqual(Symbols.short("partial apply forwarder for closure #1 () -> () in Harbor.Card.body.getter : some"), "closure #1 in Card.body.getter")
    XCTAssertEqual(Symbols.short("Harbor.each(_: (Swift.Int, Swift.Int) -> (), done: Swift.Bool) -> ()"), "each(_:done:)")
    XCTAssertEqual(Symbols.readable("-[UIApplication _run]"), "-[UIApplication _run]")
  }

  /// The same table the Android kit is tested with.
  func testTextIsCleanedTheWayTheAndroidKitDoes() throws {
    let table = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../scrub.json").standardizedFileURL
    let all = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: table)) as? [String: Any])
    let kinds: [(String, (String) -> String)] = [("message", { Scrub.message($0) }), ("text", { Scrub.text($0) }), ("route", { Scrub.route($0) }), ("host", { Scrub.host($0) })]
    for (kind, clean) in kinds {
      for c in try XCTUnwrap(all[kind] as? [[String]]) { XCTAssertEqual(clean(c[0]), c[1], "\(kind): \(c[0])") }
    }
    XCTAssertEqual(Scrub.text(String(repeating: "a", count: 5000)).count, 300)
    let v = Scrub.values(["user_password": 1234, "rows": 12, "who": "ada@example.com"])
    XCTAssertEqual(v["user_password"] as? String, "[hidden]")
    XCTAssertEqual(v["rows"] as? Int, 12)
    XCTAssertEqual(v["who"] as? String, "[email]")
  }

  func testTheServersTraceIsReadFromItsAnswer() {
    func answer(_ h: String?) -> HTTPURLResponse { HTTPURLResponse(url: URL(string: "https://a.example/b")!, statusCode: 500, httpVersion: nil, headerFields: h.map { ["Server-Timing": $0] })! }
    let t = Requests.trace(answer("db;dur=3, traceparent;desc=\"00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01\""))
    XCTAssertEqual(t?.trace, "4bf92f3577b34da6a3ce929d0e0e4736")
    XCTAssertEqual(t?.span, "00f067aa0ba902b7")
    XCTAssertNil(Requests.trace(answer("db;dur=3")))
    XCTAssertNil(Requests.trace(answer(nil)))
  }

  func testACrashFileThatWasCutShortIsNoReport() {
    XCTAssertNil(CrashReport(""))
    XCTAssertNil(CrashReport("something else"))
    XCTAssertNil(CrashReport("GCC1\n"))
    XCTAssertNotNil(CrashReport("GCC1\nsig 5 1 0\nts 1\nf zz\n"))
  }
}
