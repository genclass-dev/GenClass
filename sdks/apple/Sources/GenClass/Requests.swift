// Requests made with URLSession, watched. Each task says when its state changes (setState:); GenClass listens there and
// passes the call on first. Nothing about the task, its request or its answer is read before it is over or ever changed.

import Foundation
import ObjectiveC

enum Requests {
  private static var on = false
  private static var began: UInt8 = 0
  private static let mark = "dev.genclass.over"

  static func install() {
    guard !on else { return }
    on = true
    // the class that does the work is private and differs between systems: ask a task that is never started
    let session = URLSession(configuration: .ephemeral)
    guard let url = URL(string: "https://genclass.invalid/") else { return }
    let task = session.dataTask(with: url)
    let sel = NSSelectorFromString("setState:")
    var cls: AnyClass? = object_getClass(task)
    while let c = cls {
      let up: AnyClass? = class_getSuperclass(c)
      if let m = class_getInstanceMethod(c, sel) {
        let same = up.flatMap { class_getInstanceMethod($0, sel) } == m
        // the highest class that has the method is enough: a subclass's own version calls it
        if !same, up.flatMap({ class_getInstanceMethod($0, sel) }) == nil { watch(m, sel) }
      }
      cls = up
    }
    task.cancel()
    session.invalidateAndCancel()
  }

  private static func watch(_ m: Method, _ sel: Selector) {
    typealias SetState = @convention(c) (AnyObject, Selector, Int) -> Void
    let old = unsafeBitCast(method_getImplementation(m), to: SetState.self)
    let block: @convention(block) (AnyObject, Int) -> Void = { me, state in
      old(me, sel, state)
      if let t = me as? URLSessionTask { changed(t, state) }
    }
    method_setImplementation(m, imp_implementationWithBlock(block))
  }

  private static func changed(_ t: URLSessionTask, _ state: Int) {
    // a task sets its state while it is being made, too: only these two say something
    // and only of these two kinds: a download of a film for later raises when it is asked for its request, and a socket
    // that stays open is no request that took two hours
    guard t is URLSessionDataTask || t is URLSessionDownloadTask else { return }
    guard state == URLSessionTask.State.running.rawValue || state == URLSessionTask.State.completed.rawValue, let c = Client.shared, c.options.requests else { return }
    if state == URLSessionTask.State.running.rawValue {
      if objc_getAssociatedObject(t, &began) == nil { objc_setAssociatedObject(t, &began, NSNumber(value: ProcessInfo.processInfo.systemUptime), .OBJC_ASSOCIATION_RETAIN) }
      return
    }
    guard let from = objc_getAssociatedObject(t, &began) as? NSNumber, from.doubleValue > 0 else { return }
    objc_setAssociatedObject(t, &began, NSNumber(value: -1), .OBJC_ASSOCIATION_RETAIN)
    guard let r = t.originalRequest ?? t.currentRequest, let url = r.url, let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http", !Transport.own(url) else { return }
    let answer = t.response as? HTTPURLResponse
    if let e = t.error as NSError?, e.code == NSURLErrorCancelled { return }
    c.request(
      (r.httpMethod ?? "GET").uppercased(), url, status: answer?.statusCode ?? 0, error: t.error,
      ms: max(0, (ProcessInfo.processInfo.systemUptime - from.doubleValue) * 1000), server: answer.flatMap(trace))
  }

  /// `Server-Timing: traceparent;desc="00-<trace>-<span>-01"`: the server's own trace of this request, when it says so.
  static func trace(_ a: HTTPURLResponse) -> (trace: String, span: String)? {
    guard let h = a.value(forHTTPHeaderField: "Server-Timing"),
      let r = h.range(of: #"traceparent;\s*desc="?00-[0-9a-f]{32}-[0-9a-f]{16}-"#, options: .regularExpression)
    else { return nil }
    let p = h[r].split(separator: "-")
    return p.count >= 3 ? (String(p[p.count - 2]), String(p[p.count - 1])) : nil
  }
}
