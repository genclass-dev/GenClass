import Foundation
import Network

/// A collector on this machine that keeps what it is sent, and an app's server that answers what a test asks.
final class Collector: @unchecked Sendable {
  private let listener: NWListener
  private let q = DispatchQueue(label: "collector")
  private let lock = NSLock()
  private var got: [[String: Any]] = []
  var status = 202
  /// Where the collector says it has moved to.
  var moved: String?
  /// Headers and status for any path but the collector's own.
  var app: (status: Int, headers: [String: String]) = (200, [:])
  private(set) var appHeaders: [String] = []

  var bodies: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return got }
  func all(_ kind: String) -> [[String: Any]] { bodies.flatMap { $0[kind] as? [[String: Any]] ?? [] } }
  var origin: String { "http://127.0.0.1:\(listener.port!.rawValue)" }

  init() throws {
    listener = try NWListener(using: .tcp, on: .any)
    let ready = DispatchSemaphore(value: 0)
    listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
    listener.newConnectionHandler = { [weak self] c in
      guard let self else { return }
      c.start(queue: self.q)
      self.read(c, Data())
    }
    listener.start(queue: q)
    ready.wait()
  }
  deinit { listener.cancel() }

  private func read(_ c: NWConnection, _ had: Data) {
    c.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] data, _, done, _ in
      guard let self else { return }
      var all = had
      if let data { all.append(data) }
      guard let split = all.range(of: Data("\r\n\r\n".utf8)) else {
        if !done { self.read(c, all) }
        return
      }
      let head = String(decoding: all[..<split.lowerBound], as: UTF8.self)
      let length = head.split(separator: "\r\n").first { $0.lowercased().hasPrefix("content-length:") }.flatMap { Int($0.split(separator: ":")[1].trimmingCharacters(in: .whitespaces)) } ?? 0
      let body = all[split.upperBound...]
      if body.count < length {
        self.read(c, all)
        return
      }
      let own = head.contains("/v1/ingest")
      if own {
        // gzip: a header of 10 bytes, deflate, 8 bytes at the end
        if let raw = try? (Data(body.dropFirst(10).dropLast(8)) as NSData).decompressed(using: .zlib) as Data, let o = try? JSONSerialization.jsonObject(with: raw) as? [String: Any], self.status < 300 {
          self.lock.lock()
          self.got.append(o)
          self.lock.unlock()
        }
      } else {
        self.appHeaders = head.components(separatedBy: "\r\n")
      }
      let code = own ? self.status : self.app.status
      let extra = own ? self.moved.map { "location: \($0)\r\n" } ?? "" : self.app.headers.map { "\($0.key): \($0.value)\r\n" }.joined()
      c.send(content: Data("HTTP/1.1 \(code) X\r\n\(extra)content-length: 2\r\nconnection: close\r\n\r\n{}".utf8), completion: .contentProcessed { _ in c.cancel() })
    }
  }
}
