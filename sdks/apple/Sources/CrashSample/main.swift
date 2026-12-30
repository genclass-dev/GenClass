// A program that breaks on purpose, for the tests: `CrashSample <key> <endpoint> <what>`.

import AVFoundation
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
case "typed":
  GenClass.report(NSError(domain: "Booking", code: 4, userInfo: [NSLocalizedDescriptionKey: "Could not book “Mara Lind” for 'Dr O'Brien'"]))
  GenClass.log("called +1 416 555 0199", ["password": "hunter22", "from": "mara@example.com", "share": Double.nan])
  Thread.sleep(forTimeInterval: 1)
  GenClass.stop()
  Thread.sleep(forTimeInterval: 1)
case "odd":
  // times that are none, from an app that measured them itself, and work that ends after everything was stopped
  for ms in [Double.nan, .infinity, -.infinity, -5, 1e300] { GenClass.request("GET", URL(string: "https://example.com/times")!, status: 200, ms: ms) }
  let t = GenClass.begin("Export the week")
  GenClass.stop()
  Thread.sleep(forTimeInterval: 1)
  t.end()
  o.freezeSeconds = .infinity
  GenClass.start(key: a[1], options: o)
  Thread.sleep(forTimeInterval: 1)
  GenClass.log("started again")
  Thread.sleep(forTimeInterval: 0.2)
  GenClass.stop()
  Thread.sleep(forTimeInterval: 1)
case "long": fatalError(String(repeating: "予約が見つかりません。", count: 60))
case "waiting":
  GenClass.log("chose a time")
  Thread.sleep(forTimeInterval: 3)
  addCard()
case "loop":
  for _ in 0..<500 { do { try book() } catch { GenClass.report(error) } }
  Thread.sleep(forTimeInterval: 2)
case "video":
  // a film kept for later: its task raises when it is asked for its request
  let s = AVAssetDownloadURLSession(configuration: .background(withIdentifier: "dev.genclass.sample.\(getpid())"), assetDownloadDelegate: nil, delegateQueue: nil)
  let t = s.makeAssetDownloadTask(asset: AVURLAsset(url: URL(string: a[4])!), assetTitle: "Film", assetArtworkData: nil, options: nil)
  t?.resume()
  Thread.sleep(forTimeInterval: 1)
  t?.cancel()
  Thread.sleep(forTimeInterval: 1)
  print(t == nil ? "no task" : "task \(t!.state.rawValue)")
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
