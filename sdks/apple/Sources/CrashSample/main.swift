// A program that breaks on purpose, for the tests: `CrashSample <key> <endpoint> <what>`.

import Foundation
import GenClass

struct Card { var photo: String? }
enum BookingError: Error { case noSlot(id: Int) }

@inline(never) func savePhoto(_ c: Card) -> Int {
  let n = c.photo!.count
  return n
}
@inline(never) func addCard() { print(savePhoto(Card(photo: CommandLine.arguments.count > 9 ? "x" : nil))) }
@inline(never) func again(_ n: Int) -> Int { n == Int.min ? 0 : again(n + 1) + 1 }
@inline(never) func book() throws { throw BookingError.noSlot(id: 12) }

let a = CommandLine.arguments
guard a.count > 3, let endpoint = URL(string: a[2]) else { exit(64) }
var o = GenClass.Options()
o.endpoint = endpoint
o.release = ProcessInfo.processInfo.environment["RELEASE"] ?? "sample@1.0+1"
o.environment = "production"
o.sampleRate = 1
o.debug = true
let before = DispatchTime.now().uptimeNanoseconds
GenClass.start(key: a[1], options: o)
if a[3] == "time" { print("start took \((DispatchTime.now().uptimeNanoseconds - before) / 1000) us") }
GenClass.screen("Insurance card")
Thread.sleep(forTimeInterval: 0.3)

switch a[3] {
case "nil": addCard()
case "index": print([1, 2][a.count + 5])
case "fatal": fatalError("no clinic for patient ada@example.com")
case "exception": NSException(name: .invalidArgumentException, reason: "the date is missing", userInfo: nil).raise()
case "memory": print(UnsafePointer<Int>(bitPattern: 0x10)!.pointee)
case "overflow": print(again(a.count))
case "abort": abort()
case "thread":
  Thread.detachNewThread { addCard() }
  Thread.sleep(forTimeInterval: 5)
case "raise": raise(SIGSEGV)
case "kill": kill(getpid(), SIGKILL)
case "handled":
  do { try book() } catch { GenClass.report(error) }
  GenClass.log("clinic is full", level: .warning, ["open": 0])
  GenClass.count("bookings", 2)
  GenClass.measure("Find a time") { Thread.sleep(forTimeInterval: 0.02) }
  Thread.sleep(forTimeInterval: 2)
  GenClass.stop()
  Thread.sleep(forTimeInterval: 1)
case "request":
  let done = DispatchSemaphore(value: 0)
  URLSession.shared.dataTask(with: URL(string: a[4])!) { _, _, _ in done.signal() }.resume()
  done.wait()
  Thread.sleep(forTimeInterval: 2)
case "hang":
  DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { Thread.sleep(forTimeInterval: 3.2) }
  RunLoop.main.run(until: Date().addingTimeInterval(6))
default: Thread.sleep(forTimeInterval: 1.5)
}
