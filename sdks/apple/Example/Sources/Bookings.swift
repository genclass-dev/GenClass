import GenClass
import SwiftUI

struct Booking: Identifiable {
  let id: Int
  let name: String
  let time: String
  var photo: Data?
}

final class Clinic: ObservableObject {
  @Published var bookings = [
    Booking(id: 1, name: "Check-up", time: "09:30"),
    Booking(id: 2, name: "Vaccination", time: "11:00"),
    Booking(id: 3, name: "Follow-up", time: "14:15"),
  ]
  @Published var note = ""

  /// The bug: a card without a photo has none to read.
  func saveCard(_ b: Booking) {
    let photo = b.photo!
    note = "Saved \(photo.count) bytes"
  }

  func confirm(_ b: Booking) async {
    guard let base = Bundle.main.object(forInfoDictionaryKey: "HarborCollector") as? String, let u = URL(string: base.replacingOccurrences(of: "/api", with: "") + "/harbor/bookings/\(4100 + b.id)/confirm") else { return }
    var r = URLRequest(url: u)
    r.httpMethod = "POST"
    let answer = try? await URLSession.shared.data(for: r)
    let status = (answer?.1 as? HTTPURLResponse)?.statusCode ?? 0
    await MainActor.run { note = status == 200 ? "Confirmed" : "Not confirmed" }
  }

  /// The other bug: work that belongs in the background.
  func export() {
    let until = Date().addingTimeInterval(3.5)
    var n = 0
    while Date() < until { n &+= 1 }
    note = "Exported"
  }
}

struct Bookings: View {
  @StateObject private var clinic = Clinic()

  var body: some View {
    NavigationStack {
      List {
        Section("Today") {
          ForEach(clinic.bookings) { b in
            NavigationLink { InsuranceCard(clinic: clinic, booking: b) } label: {
              LabeledContent(b.name, value: b.time)
            }
          }
        }
        Section {
          Button("Confirm the first booking") { Task { await clinic.confirm(clinic.bookings[0]) } }
          Button("Export the week") { clinic.export() }
        } footer: { Text(clinic.note) }
      }
      .navigationTitle("Harbor")
    }
    .genclassScreen("Bookings")
  }
}

struct InsuranceCard: View {
  @ObservedObject var clinic: Clinic
  let booking: Booking

  var body: some View {
    Form {
      LabeledContent("Booking", value: booking.name)
      Button("Save the card") { clinic.saveCard(booking) }
    }
    .navigationTitle("Insurance card")
    .genclassScreen("Insurance card")
  }
}
