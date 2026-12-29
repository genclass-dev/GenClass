// GenClass for Apple platforms: what an app calls. One line starts it; everything else is optional.
//
// Invariants:
// - It never changes what the app does and never throws or traps into it. A request, an answer, a screen or a tap is
//   looked at, never held, changed or added to. A crash stays the crash it was.
// - Without a valid project key it does nothing at all: no handler, no thread, no file.
// - Nothing is sent but what docs/platform/PROTOCOL.md lists, cut down on the device first (Scrub.swift): no text from
//   a screen, no typed text, no header, no body, no address, no user.

import Foundation
import GenClassCore

public enum GenClass {
  /// How serious a report or a log line is.
  public enum Level: String, Sendable { case debug, info, warning, error, fatal }

  /// Every option has a default that is right for most apps.
  public struct Options: Sendable {
    /// Where reports go.
    public var endpoint = URL(string: "https://genclass.dev/api")!
    /// The version, as `name@version+build`. From the app's Info.plist when nil.
    public var release: String?
    /// `production`, `testflight` or `development`, told from how the app was built when nil.
    public var environment: String?
    /// What this part of your product is called. The app's own name when nil.
    public var service: String?
    /// Crashes, with the reason and the line.
    public var crashes = true
    /// Moments when the screen froze for longer than this many seconds; 0 turns it off.
    public var hangSeconds: Double = 2
    /// Requests made with URLSession: method, path, status and time. Never a header, a body or a query.
    public var requests = true
    /// Which screens were shown and which controls were used (UIKit), as names from your code. Never their text.
    public var screens = true
    /// The share of requests and measurements sent for the Speed view, 0 to 1.
    public var sampleRate: Double = 0.2
    /// Says in the console what is sent and what went wrong.
    public var debug = false
    public init() {}
  }

  /// Starts GenClass. Call it once, first thing in your app.
  ///
  ///     GenClass.start(key: "gc_...")
  ///
  /// Without `key`, the project key is read from `GenClassKey` in the app's Info.plist.
  public static func start(key: String? = nil, options: Options = Options()) {
    Client.start(key: key ?? Bundle.main.object(forInfoDictionaryKey: "GenClassKey") as? String, options: options)
  }

  /// Stops recording and sending until `start` is called again.
  public static func stop() { Client.stop() }

  /// Reports an error your code caught.
  @inline(never)
  public static func report(_ error: any Error, level: Level = .error, file: String = #fileID, line: Int = #line, function: String = #function) {
    guard let c = Client.shared else { return }
    var at = [UInt64](repeating: 0, count: Int(GCC_FRAMES_MAX))
    let n = Int(gcc_here(&at, GCC_FRAMES_MAX))
    // the first is inside this function; the second is the caller, whose place Swift already told us
    c.report(error, level: level, frames: Array(at.prefix(n).dropFirst()), file: file, line: line, function: function)
  }

  /// Writes one line to the Logs view, with up to 16 short values.
  public static func log(_ message: String, level: Level = .info, _ values: [String: Any] = [:]) {
    Client.shared?.log(message, level: level, values: values)
  }

  /// Names the screen the person is on. In SwiftUI, use `.genclassScreen("Booking")`.
  public static func screen(_ name: String) { Client.shared?.screen(name) }

  /// Adds to a number you want to follow, such as orders placed.
  public static func count(_ name: String, _ by: Double = 1, tags: [String: String] = [:]) {
    Client.shared?.metric(name, type: "counter", value: by, unit: nil, tags: tags)
  }

  /// Records a value as it is now, such as the length of a queue.
  public static func gauge(_ name: String, _ value: Double, unit: String? = nil, tags: [String: String] = [:]) {
    Client.shared?.metric(name, type: "gauge", value: value, unit: unit, tags: tags)
  }

  /// Times a piece of work for the Speed view. An error it throws passes through unchanged.
  public static func measure<T>(_ name: String, _ work: () throws -> T) rethrows -> T {
    guard let c = Client.shared else { return try work() }
    let s = c.begin(name)
    do {
      let r = try Span.$current.withValue(s) { try work() }
      c.end(s, ok: true)
      return r
    } catch {
      c.end(s, ok: false)
      throw error
    }
  }

  /// Times a piece of async work for the Speed view. An error it throws passes through unchanged.
  public static func measure<T>(_ name: String, _ work: () async throws -> T) async rethrows -> T {
    guard let c = Client.shared else { return try await work() }
    let s = c.begin(name)
    do {
      let r = try await Span.$current.withValue(s) { try await work() }
      c.end(s, ok: true)
      return r
    } catch {
      c.end(s, ok: false)
      throw error
    }
  }

  /// Crashes the app, to see a crash arrive. Does nothing in a release build that was not asked to with `inRelease`.
  public static func testCrash(inRelease: Bool = false) {
    #if !DEBUG
      guard inRelease else { return }
    #endif
    let nothing: Int? = ProcessInfo.processInfo.arguments.isEmpty ? 1 : nil
    print(nothing!)
  }
}

#if canImport(SwiftUI)
  import SwiftUI

  extension View {
    /// Names this screen in GenClass: problems on it say where they happened.
    public func genclassScreen(_ name: String) -> some View {
      onAppear { GenClass.screen(name) }
    }
  }
#endif
