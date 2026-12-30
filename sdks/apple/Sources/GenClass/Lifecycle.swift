// The app coming and going, its screens and its controls, and exceptions nobody caught.

import Foundation
import GenClassCore
import ObjectiveC

#if canImport(UIKit)
  import UIKit
#elseif canImport(AppKit)
  import AppKit
#endif

enum Exceptions {
  private static var old: (@convention(c) (NSException) -> Void)?
  private static var on = false

  static func install() {
    guard !on else { return }
    on = true
    old = NSGetUncaughtExceptionHandler()
    NSSetUncaughtExceptionHandler { e in
      var at = e.callStackReturnAddresses.prefix(Int(GCC_FRAMES_MAX)).map(\.uint64Value)
      if Client.shared != nil { gcc_crash_exception(e.name.rawValue, e.reason ?? "", &at, Int32(at.count)) }
      Exceptions.old?(e)
    }
  }
}

enum Lifecycle {
  private static var on = false

  static func install() {
    // after `stop` and `start` too: the app is on screen, and nothing will say so
    DispatchQueue.main.async { begin() }
    guard !on else { return }
    on = true
    let n = NotificationCenter.default
    func when(_ name: Notification.Name, _ f: @escaping @Sendable (Client) -> Void) {
      n.addObserver(forName: name, object: nil, queue: nil) { _ in if let c = Client.shared { f(c) } }
    }
    #if canImport(UIKit)
      when(UIApplication.didBecomeActiveNotification) {
        launched($0)
        $0.active()
      }
      when(UIApplication.willResignActiveNotification) { $0.inactive() }
      when(UIApplication.didEnterBackgroundNotification) { $0.background() }
      when(UIApplication.willTerminateNotification) { $0.quit() }
      when(UIApplication.didReceiveMemoryWarningNotification) { $0.memoryWarning() }
      if Client.shared?.options.screens ?? true { DispatchQueue.main.async { watchScreens() } }
    #elseif canImport(AppKit)
      when(NSApplication.didFinishLaunchingNotification) { launched($0) }
      when(NSApplication.didBecomeActiveNotification) { $0.active() }
      when(NSApplication.willResignActiveNotification) { $0.unwatched() }
      when(NSApplication.willTerminateNotification) { $0.quit() }
    #endif
  }

  private static var measured = false
  private static var ready: UInt64 = 0

  /// The main thread's first free moment. When GenClass was started later than that, after a question about consent for
  /// one, the app is on screen already and no notification will say so.
  @MainActor private static func begin() {
    if ready == 0 { ready = nowMs() }
    #if canImport(UIKit)
      // not by its name: an extension may not ask for it, and has none
      if Bundle.main.bundlePath.hasSuffix(".appex") { return }
      let app = (UIApplication.self as AnyObject).perform(NSSelectorFromString("sharedApplication"))?.takeUnretainedValue() as? UIApplication
      if app?.applicationState == .active, late() { measured = true }
    #elseif canImport(AppKit)
      // NSApplication.shared would make one, and take the place of the app's own kind
      if Client.hasScreens, let app = NSApp, app.isActive { _ = late() }
    #endif
  }

  /// The app was on screen before GenClass was started: the next time it comes to the front is not the app opening.
  private static func late() -> Bool {
    guard let c = Client.shared, c.run.pointee.active == 0 else { return false }
    c.active()
    return true
  }

  /// From the start of the process to the first screen. Not when the system started the app ahead of time.
  private static func launched(_ c: Client) {
    if measured { return }
    measured = true
    let from = gcc_process_start(), now = nowMs()
    // one that the system had started in the background, for a push message, was not being opened all that time
    guard from > 0, now > from, now - from < 60_000, ready == 0 || now < ready + 5000, ProcessInfo.processInfo.environment["ActivePrewarm"] != "1", !gcc_debugged() else { return }
    var s = c.begin("Opening the app")
    s.sampled = true
    s.start = Double(from)
    c.end(s, ok: true, op: "app.start", ms: Double(now - from))
  }

  #if canImport(UIKit)
    private static func watchScreens() {
      typealias Appear = @convention(c) (UIViewController, Selector, Bool) -> Void
      let sel = #selector(UIViewController.viewDidAppear(_:))
      if let m = class_getInstanceMethod(UIViewController.self, sel) {
        let old = unsafeBitCast(method_getImplementation(m), to: Appear.self)
        let block: @convention(block) (UIViewController, Bool) -> Void = { me, animated in
          old(me, sel, animated)
          if let c = Client.shared, c.options.screens, let n = name(of: me) { c.screen(n) }
        }
        method_setImplementation(m, imp_implementationWithBlock(block))
      }
      typealias Send = @convention(c) (UIApplication, Selector, Selector, AnyObject?, AnyObject?, UIEvent?) -> Bool
      let send = #selector(UIApplication.sendAction(_:to:from:for:))
      if let m = class_getInstanceMethod(UIApplication.self, send) {
        let old = unsafeBitCast(method_getImplementation(m), to: Send.self)
        let block: @convention(block) (UIApplication, Selector, AnyObject?, AnyObject?, UIEvent?) -> Bool = { me, action, target, sender, event in
          if let c = Client.shared, c.options.screens, sender is UIControl || sender is UIBarButtonItem {
            let a = NSStringFromSelector(action)
            if !a.hasPrefix("_") { c.crumb(GCC_CLICK, a.replacingOccurrences(of: ":", with: "")) }
          }
          return old(me, send, action, target, sender, event)
        }
        method_setImplementation(m, imp_implementationWithBlock(block))
      }
    }

    /// The screen's name from its class, for the app's own classes: `BookingViewController` is `Booking`.
    private static func name(of v: UIViewController) -> String? {
      guard Bundle(for: type(of: v)).bundlePath.hasPrefix(Bundle.main.bundlePath) else { return nil }
      var n = String(describing: type(of: v))
      if n.contains("<") || n.contains("Hosting") { return nil }
      for end in ["ViewController", "Controller", "VC"] where n.hasSuffix(end) && n.count > end.count {
        n.removeLast(end.count)
        break
      }
      return n
    }
  #endif
}
