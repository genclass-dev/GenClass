import GenClass
import SwiftUI

@main
struct HarborApp: App {
  init() {
    var o = GenClass.Options()
    // only this example names a collector: it runs on the same Mac
    if let s = Bundle.main.object(forInfoDictionaryKey: "HarborCollector") as? String, let u = URL(string: s), !s.isEmpty { o.endpoint = u }
    o.sampleRate = 1
    o.debug = true
    GenClass.start(options: o)
  }

  var body: some Scene { WindowGroup { Bookings() } }
}
