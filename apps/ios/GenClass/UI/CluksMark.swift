// Cluks's mark: GenClass's G turned a quarter turn clockwise, and nothing added. One flat colour, and it never moves.
// The same shape as the logo (Mark, UI/Theme.swift), so another app draws it by turning its own copy of the logo.
// Decoration: hidden from VoiceOver. The button or the text beside it says "Cluks".

import SwiftUI

struct CluksMark: View {
    var size: CGFloat = 30
    var color: Color = Theme.green

    var body: some View {
        Mark()
            .fill(color, style: FillStyle(eoFill: true))
            .frame(width: size, height: size)
            .rotationEffect(.degrees(90))
            .accessibilityHidden(true)
    }
}
