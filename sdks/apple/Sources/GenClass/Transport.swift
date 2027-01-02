// Files waiting to be sent, and the one request at a time that sends them. On the client's queue, but for the network's
// own answer, which comes back to `q`.
//
// 2xx and any refusal but 408 and 429 end a file: a body the collector does not take will not be taken later. 429, 5xx
// and no answer leave it for the next time, later each time, and not before the time the collector named. A file older
// than 7 days goes unsent, and so do the oldest past 40, those that say how a run ended last of all.

import Foundation
import GenClassCore

final class Transport: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  private static let filesMax = 40
  private static let daysMax = 7.0
  private static let end = "-end.gz"
  private let url: URL
  private let key: String
  private let dir: URL
  private let debug: Bool
  private let q = DispatchQueue(label: "dev.genclass.send", qos: .utility)
  private var busy = false
  private var all = false
  private var waiting: [@Sendable (Double) -> Void] = []
  /// When to try again, by a clock nobody sets; how often it failed in a row; nobody answered.
  private var notBefore: UInt64 = 0
  private var failures = 0
  private var unreachable = false
  private var seq = 0
  // made when the first file is sent, on q: making one takes milliseconds the app's start should not pay for
  private lazy var session: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.timeoutIntervalForRequest = 15
    c.httpCookieStorage = nil
    c.urlCache = nil
    c.waitsForConnectivity = false
    return URLSession(configuration: c, delegate: self, delegateQueue: nil)
  }()

  init(key: String, endpoint: URL, dir: URL, debug: Bool) {
    self.key = key
    self.dir = dir
    self.debug = debug
    url = endpoint.appendingPathComponent("v1/ingest")
    super.init()
    q.async { Client.folder(dir) }
  }

  /// Nanoseconds, also while the device slept: a server that asked for a minute has had it by then.
  private static func now() -> UInt64 { clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) }

  static func own(_ u: URL) -> Bool { u.path.hasSuffix("/v1/ingest") }

  /// An answer that points somewhere else is not followed: a report goes where the app was told, or waits.
  func urlSession(_ s: URLSession, task: URLSessionTask, willPerformHTTPRedirection r: HTTPURLResponse, newRequest: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  /// A body as it is sent; nil when it cannot be one.
  static func zip(_ body: [String: Any]) -> Data? {
    guard JSONSerialization.isValidJSONObject(body), let json = try? JSONSerialization.data(withJSONObject: body) else { return nil }
    var n = 0
    let zipped: Data? = json.withUnsafeBytes { p in
      gcc_gzip(p.bindMemory(to: UInt8.self).baseAddress, json.count, &n).map { Data(bytesNoCopy: $0, count: n, deallocator: .free) }
    }
    return zipped.flatMap { $0.count < 1_000_000 ? $0 : nil }
  }

  /// Writes a body to its file. Called before anything is sent, so what is in it is not lost with the process. `end`: how
  /// a run ended is in it. It is sent before anything else, and kept when others have to go.
  /// False when there was no room for it, or no place that can be written to now; one that never can be is done with.
  @discardableResult
  func keep(_ body: [String: Any], end: Bool = false) -> Bool {
    guard let zipped = Transport.zip(body) else {
      if debug { print("GenClass: a report could not be written down") }
      return true
    }
    return q.sync { tried { try zipped.write(to: name(end: end), options: Transport.writing) } }
  }

  /// Takes a file a run that is over had ready, when it had one.
  func adopt(_ file: URL) -> Bool {
    if !FileManager.default.fileExists(atPath: file.path) { return true }
    return q.sync { tried { try FileManager.default.moveItem(at: file, to: name(end: false)) } }
  }

  private func tried(_ f: () throws -> Void) -> Bool {
    do {
      try f()
      return true
    } catch {
      if debug { print("GenClass: a report could not be written down: \(error.localizedDescription)") }
      return false
    }
  }

  /// As the folder is: the file is made elsewhere first, where an app's own rule for its files may hold.
  static var writing: Data.WritingOptions {
    #if os(iOS) || os(tvOS) || os(visionOS)
      return [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
    #else
      return .atomic
    #endif
  }

  private func name(end: Bool) -> URL {
    seq += 1
    return dir.appendingPathComponent(String(format: "%013llu-%04d-%@", nowMs(), seq % 10_000, Span.hex(3)) + (end ? Transport.end : ".gz"))
  }

  private func files() -> [URL] {
    func ends(_ u: URL) -> Bool { u.lastPathComponent.hasSuffix(Transport.end) }
    let oldest = Date().timeIntervalSince1970 * 1000 - Transport.daysMax * 86_400_000
    var keep: [URL] = []
    for f in ((try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []) where f.pathExtension == "gz" {
      if (Double(f.lastPathComponent.prefix(13)) ?? 0) < oldest { try? FileManager.default.removeItem(at: f) } else { keep.append(f) }
    }
    keep.sort { ends($0) != ends($1) ? ends($0) : $0.lastPathComponent < $1.lastPathComponent }
    let n = keep.filter(ends).count
    while keep.count > Transport.filesMax { try? FileManager.default.removeItem(at: keep.remove(at: n < keep.count ? n : 0)) }
    return keep
  }

  /// The app was opened: a device that had no network may have one now. What a server asked for still holds.
  func opened() {
    q.async { [self] in if unreachable { notBefore = 0 } }
  }

  /// Sends every file there is, or only those that say how a run `ended`; `then` is called when that is over, sent or
  /// not, with the seconds to wait before the next try, 0 when nothing is left.
  func send(ended: Bool = false, then: @escaping @Sendable (Double) -> Void) {
    q.async { [self] in
      if !ended { all = true }
      waiting.append(then)
      if !busy { next() }
    }
  }

  /// Held while files are being sent: another process of the app, or one that was stopped a moment ago, may be at them.
  private var lock: Int32 = -1

  private func next() {
    let at = dir.appendingPathComponent("lock").path
    if lock < 0 { lock = gcc_lock(at) }
    if lock < 0, access(at, W_OK) == 0 {
      all = false
      let w = waiting
      waiting = []
      w.forEach { $0(5) }
      return
    }
    let left = files(), now = Transport.now()
    guard now >= notBefore, let f = left.first, all || f.lastPathComponent.hasSuffix(Transport.end), let body = try? Data(contentsOf: f) else {
      busy = false
      all = false
      if lock >= 0 { gcc_unlock(lock) }
      lock = -1
      let w = waiting, wait = left.isEmpty || now >= notBefore ? 0 : Double(notBefore - now) / 1e9
      waiting = []
      w.forEach { $0(wait) }
      return
    }
    busy = true
    var r = URLRequest(url: url)
    r.httpMethod = "POST"
    r.setValue("application/json", forHTTPHeaderField: "content-type")
    r.setValue("gzip", forHTTPHeaderField: "content-encoding")
    r.setValue("Bearer \(key)", forHTTPHeaderField: "authorization")
    r.httpBody = body
    session.dataTask(with: r) { [weak self] _, answer, error in
      guard let self else { return }
      let status = (answer as? HTTPURLResponse)?.statusCode ?? 0
      let asked = (answer as? HTTPURLResponse)?.value(forHTTPHeaderField: "retry-after").flatMap(Double.init) ?? 0
      self.q.async {
        if self.debug { print("GenClass: sent \(body.count) bytes, " + (status > 0 ? "answered \(status)" : "no answer: \(error?.localizedDescription ?? "unknown")")) }
        if (200..<300).contains(status) || ((400..<500).contains(status) && status != 429 && status != 408) {
          try? FileManager.default.removeItem(at: f)
          self.failures = 0
        } else {
          self.unreachable = status == 0
          self.notBefore = Transport.now() + UInt64(Transport.wait(self.failures, asked) * 1e9)
          self.failures += 1
        }
        self.next()
      }
    }.resume()
  }

  /// Half a minute, then twice as long each time, up to an hour, and not every device at the same moment.
  static func wait(_ failures: Int, _ asked: Double) -> Double {
    min(max(asked.isFinite ? asked : 0, 30 * pow(2, Double(min(failures, 7)))), 3600) + Double.random(in: 0..<5)
  }
}
