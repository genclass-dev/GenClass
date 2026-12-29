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

  func testWhatNamesAPersonOrASecretStaysOnTheDevice() {
    XCTAssertEqual(Scrub.text("no clinic for ada@example.com"), "no clinic for [email]")
    XCTAssertFalse(Scrub.text("login failed, password=hunter22 was refused").contains("hunter22"))
    XCTAssertFalse(Scrub.text("Authorization: Bearer abc.def.ghi").contains("abc.def"))
    XCTAssertEqual(Scrub.text("GET https://api.example.com/u/7?t=1 failed"), "GET [address] failed")
    XCTAssertEqual(Scrub.text("cannot open /Users/ada/Documents/x.pdf"), "cannot open ~/Documents/x.pdf")
    XCTAssertEqual(Scrub.text("card 4242424242424242 declined"), "card [number] declined")
    XCTAssertEqual(Scrub.text(String(repeating: "a", count: 5000)).count, 300)
  }

  func testWhatThePersonTypedStaysOnTheDevice() {
    XCTAssertEqual(Scrub.text("The file \u{201c}Mara\u{2019}s notes\u{201d} couldn\u{2019}t be opened"), "The file [text] couldn\u{2019}t be opened")
    XCTAssertEqual(Scrub.text("Unable to parse the format string \"name == Mara\""), "Unable to parse the format string [text]")
    XCTAssertEqual(Scrub.text("near \"Mara\": syntax error, while compiling: SELECT * FROM p WHERE name = Mara"), "near [text]: syntax error, while compiling: [statement]")
    XCTAssertEqual(Scrub.text("could not save 'Mara' or \"Mara"), "could not save [text] or [text]")
    for s in ["Unexpectedly found nil while unwrapping an Optional value", "-[__NSCFString foo]: unrecognized selector sent to instance", "the clinic can't open and won't close"] { XCTAssertEqual(Scrub.text(s), s) }
  }

  func testAPathKeepsItsShapeAndLosesItsIds() {
    XCTAssertEqual(Scrub.route("/bookings/1234/notes"), "/bookings/:id/notes")
    XCTAssertEqual(Scrub.route("/v2/patients/3f2504e0-4f89-11d3-9a0c-0305e82c3301"), "/v2/patients/:id")
    XCTAssertEqual(Scrub.route("/users/ada%40example.com"), "/users/:id")
    XCTAssertEqual(Scrub.route("/api/find-a-time"), "/api/find-a-time")
    XCTAssertEqual(Scrub.route(""), "/")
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
