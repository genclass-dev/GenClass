// Files waiting to be sent, and the one request at a time that sends them. On the client's queue, but for the network's
// own answer, which comes back to `q`.
//
// 2xx and any refusal but 429 end a file: a body the collector does not take will not be taken later. 429, 503 and no
// answer leave it for the next time, and nothing is tried again before the time the collector named.

import Foundation
import GenClassCore

final class Transport: @unchecked Sendable {
  private static let filesMax = 40
  private static let daysMax = 7.0
  private let url: URL
  private let key: String
  private let dir: URL
  private let debug: Bool
  private let q = DispatchQueue(label: "dev.genclass.send", qos: .utility)
  private var busy = false
  private var waiting: [@Sendable () -> Void] = []
  private var notBefore = Date.distantPast
  private var seq = 0
  // made when the first file is sent, on q: making one takes milliseconds the app's start should not pay for
  private lazy var session: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.timeoutIntervalForRequest = 15
    c.httpCookieStorage = nil
    c.urlCache = nil
    c.waitsForConnectivity = false
    return URLSession(configuration: c)
  }()

  init(key: String, endpoint: URL, dir: URL, debug: Bool) {
    self.key = key
    self.dir = dir
    self.debug = debug
    url = endpoint.appendingPathComponent("v1/ingest")
    q.async {
      var d = dir
      try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
      var v = URLResourceValues()
      v.isExcludedFromBackup = true
      try? d.setResourceValues(v)
    }
  }

  static func own(_ u: URL) -> Bool { u.path.hasSuffix("/v1/ingest") }

  /// Writes a body to its file. Called before anything is sent, so what is in it is not lost with the process.
  func keep(_ body: [String: Any]) {
    guard JSONSerialization.isValidJSONObject(body), let json = try? JSONSerialization.data(withJSONObject: body) else { return }
    var n = 0
    let zipped: Data? = json.withUnsafeBytes { p in
      gcc_gzip(p.bindMemory(to: UInt8.self).baseAddress, json.count, &n).map { Data(bytesNoCopy: $0, count: n, deallocator: .free) }
    }
    guard let zipped, zipped.count < 1_000_000 else { return }
    q.sync {
      seq += 1
      let name = String(format: "%013llu-%04d-%@.gz", nowMs(), seq % 10_000, Span.hex(3))
      try? zipped.write(to: dir.appendingPathComponent(name), options: .atomic)
    }
  }

  private func files() -> [URL] {
    let all = ((try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []).filter { $0.pathExtension == "gz" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    let oldest = Date().timeIntervalSince1970 * 1000 - Transport.daysMax * 86_400_000
    var keep: [URL] = []
    for (i, f) in all.enumerated() {
      let ts = Double(f.lastPathComponent.prefix(13)) ?? 0
      if ts < oldest || i < all.count - Transport.filesMax { try? FileManager.default.removeItem(at: f) } else { keep.append(f) }
    }
    return keep
  }

  /// Sends every file there is, oldest first; `then` is called when that is over, sent or not.
  func send(then: @escaping @Sendable () -> Void) {
    q.async { [self] in
      waiting.append(then)
      if !busy { next() }
    }
  }

  private func next() {
    guard Date() >= notBefore, let f = files().first, let body = try? Data(contentsOf: f) else {
      busy = false
      let w = waiting
      waiting = []
      w.forEach { $0() }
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
      let wait = (answer as? HTTPURLResponse)?.value(forHTTPHeaderField: "retry-after").flatMap(Double.init)
      self.q.async {
        if self.debug { print("GenClass: sent \(body.count) bytes, " + (status > 0 ? "answered \(status)" : "no answer: \(error?.localizedDescription ?? "unknown")")) }
        if (200..<300).contains(status) || ((400..<500).contains(status) && status != 429 && status != 408) {
          try? FileManager.default.removeItem(at: f)
        } else {
          self.notBefore = Date().addingTimeInterval(min(max(wait ?? 30, 5), 3600))
        }
        self.next()
      }
    }.resume()
  }
}
