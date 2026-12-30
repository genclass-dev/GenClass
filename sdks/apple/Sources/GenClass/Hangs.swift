// The screen freezes when the main thread is busy for too long. The main run loop says when it starts and stops being
// busy; a timer looks twice a second while the app is on screen, and only then. When the main thread has been busy for
// longer than the limit, its frames are read once and written to a file: if the system closes the app before the freeze
// ends, the next start reports it with them.

import Foundation
import GenClassCore

final class Hangs: @unchecked Sendable {
  private let limit: UInt64
  private let file: URL
  private let q = DispatchQueue(label: "dev.genclass.hangs", qos: .userInitiated)
  private var timer: DispatchSourceTimer?
  private var observer: CFRunLoopObserver?
  private var looked: UInt64 = 0
  private var seen: UInt64 = 0
  private var ignore: UInt64 = 0
  private var frames: [Address] = []
  private var ts: UInt64 = 0

  init(seconds: Double, file: URL) {
    // "never" may be written as an endless time
    limit = UInt64(min(max(0.5, seconds), 86_400) * 1e9)
    self.file = file
    let busy: CFRunLoopActivity = [.entry, .afterWaiting]
    // the last of all to hear that the main thread is about to rest: layout and drawing are done by one before
    observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity([.entry, .afterWaiting, .beforeWaiting, .exit]).rawValue, true, CFIndex.max) { _, a in
      gcc_busy_set(busy.contains(a) ? gcc_awake() : 0)
    }
    CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
  }

  func resume() {
    q.async { [self] in
      guard timer == nil else { return }
      looked = gcc_awake()
      ignore = gcc_busy_get()
      let t = DispatchSource.makeTimerSource(queue: q)
      t.schedule(deadline: .now() + 0.5, repeating: 0.5, leeway: .milliseconds(100))
      t.setEventHandler { [weak self] in self?.look() }
      timer = t
      t.resume()
    }
  }

  func pause() {
    // the main thread says so itself: whatever held it has ended, and people leave an app that does not answer
    let main = Thread.isMainThread, now = gcc_awake()
    q.async { [self] in
      timer?.cancel()
      timer = nil
      over(reported: main || gcc_busy_get() != seen, until: now)
    }
  }

  func stop() {
    if let observer { CFRunLoopRemoveObserver(CFRunLoopGetMain(), observer, .commonModes) }
    gcc_busy_set(0)
    pause()
  }

  private func look() {
    let now = gcc_awake(), since = gcc_busy_get()
    // this timer did not run either: the app was suspended or stopped in a debugger, not frozen
    let paused = now - looked > 2_000_000_000
    looked = now
    Client.shared?.beat()
    if paused { ignore = since }
    if seen > 0, since != seen { over(reported: true, until: now) }
    guard since > 0, since != ignore, since != seen, now > since, now - since > limit, !gcc_debugged() else { return }
    seen = since
    ts = nowMs()
    var at = [UInt64](repeating: 0, count: Int(GCC_FRAMES_MAX))
    let n = Int(gcc_main_frames(&at, GCC_FRAMES_MAX))
    frames = at.prefix(n).map(Address.init)
    let text = "GCC1\nsig 99 0 0\nts \(ts)\nmain 1\n" + frames.map { "f \($0.line)\n" }.joined() + "end\n"
    try? text.write(to: file, atomically: true, encoding: .utf8)
  }

  private func over(reported: Bool, until now: UInt64) {
    guard seen > 0 else { return }
    if reported, now > seen, let c = Client.shared {
      let s = Double(now - seen) / 1e9
      let (f, ids) = Symbols().frames(frames, exact: true)
      var e: [String: Any] = ["type": "Screen froze", "message": "The screen did not respond for \(String(format: "%.0f", s)) seconds", "level": "error", "handled": true, "ts": ts, "frames": f]
      if !ids.isEmpty { e["debugIds"] = ids }
      c.add(e: &e)
    }
    seen = 0
    frames = []
    try? FileManager.default.removeItem(at: file)
  }
}
