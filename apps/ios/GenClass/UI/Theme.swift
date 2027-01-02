// The dashboard's own colours and shapes (telemetry-worker/src/pages.ts :root), in the phone's light and dark
// appearance. One flat colour per surface: no gradients.
//
// Invariants:
// - Every colour here has a light and a dark value; a screen uses these, never a literal.
// - Status is said in words, coloured by degree; there is no status dot (the owner's rule for the dashboard).
// - `amber` colours a status word of degree "warn" only, never helper text on a card (the owner's rule): a caution
//   under a number is said in ink2 or ink3.

import SwiftUI
import UIKit

extension Color {
    init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

enum Theme {
    static let paper = Color(light: 0xFAF8F4, dark: 0x0C0E12)
    static let panel = Color(light: 0xFFFFFF, dark: 0x14171D)
    static let panel2 = Color(light: 0xF3F0E9, dark: 0x1B1F27)
    static let ink = Color(light: 0x15171F, dark: 0xE9EBF1)
    static let ink2 = Color(light: 0x4A4E5C, dark: 0xAEB4C2)
    static let ink3 = Color(light: 0x5F6473, dark: 0x8B92A2)
    static let rule = Color(light: 0xE6E2D9, dark: 0x222731)
    static let green = Color(light: 0x0A6A49, dark: 0x3DDC97)
    static let greenTint = Color(light: 0xE9F2EC, dark: 0x10241B)
    static let onGreen = Color(light: 0xFAF8F4, dark: 0x0C0E12)
    static let amber = Color(light: 0x8A5A00, dark: 0xE0A63C)
    static let red = Color(light: 0xB53A25, dark: 0xFF8A70)
    static let redTint = Color(light: 0xFBEDE9, dark: 0x2A1511)
    static let bar = Color(light: 0xA9ACB6, dark: 0x8B92A2)

    /** the dashboard chart's colours for the model's kinds, then "everything else" */
    static let kinds: [Color] = [
        Color(light: 0x2470D6, dark: 0x3987E5),
        Color(light: 0xD4502B, dark: 0xE8552F),
        Color(light: 0x1388AD, dark: 0x2AA3C7),
        Color(light: 0xA86C00, dark: 0xC98500),
        Color(light: 0xA04FB5, dark: 0xB964C9),
    ]
    static let kindOther = Color(light: 0x7C7D74, dark: 0x88897F)

    static func kind(_ key: String) -> Color {
        Kinds.order.firstIndex(of: key).map { kinds[$0] } ?? kindOther
    }

    static func status(_ level: Verdict.Level) -> Color {
        switch level {
        case .ok: return green
        case .minor: return ink
        case .warn: return amber
        case .bad: return red
        }
    }

    static let radius: CGFloat = 10
    static let gap: CGFloat = 12
    static let side: CGFloat = 16
}

extension View {
    /** A panel: the dashboard's card, flat, with a hairline. */
    func panel(padding: CGFloat = 14) -> some View {
        self
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.panel, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.radius, style: .continuous).strokeBorder(Theme.rule, lineWidth: 1))
    }

    /** The small label over a group of rows. */
    func sectionLabel() -> some View {
        self
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.ink3)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/** GenClass's mark, the wireframe G (telemetry-worker/src/mark.ts MARK_PATH), in the current colour. */
struct Mark: Shape {
    func path(in rect: CGRect) -> Path {
        let rings: [[(CGFloat, CGFloat)]] = [
            [(4.60, 70.39), (30.31, 97), (95.40, 97), (67.83, 41.85), (59.09, 46.22), (77.18, 82.41), (34.53, 56.46), (34.53, 23.58), (72.09, 12.36), (69.29, 3), (20.45, 17.59)],
            [(34.53, 87.23), (34.53, 63.32), (73.82, 87.23)],
            [(15.60, 67.71), (28.29, 25.45), (28.67, 25.33), (28.67, 81.24)],
        ]
        let k = min(rect.width, rect.height) / 100
        let dx = rect.minX + (rect.width - 100 * k) / 2
        let dy = rect.minY + (rect.height - 100 * k) / 2
        var p = Path()
        for ring in rings {
            for (i, pt) in ring.enumerated() {
                let q = CGPoint(x: dx + pt.0 * k, y: dy + pt.1 * k)
                if i == 0 { p.move(to: q) } else { p.addLine(to: q) }
            }
            p.closeSubpath()
        }
        return p
    }
}

struct MarkView: View {
    var size: CGFloat = 28
    var body: some View {
        Mark().fill(style: FillStyle(eoFill: true)).frame(width: size, height: size).accessibilityHidden(true)
    }
}
