// Draws the app icon: GenClass's mark (telemetry-worker/src/mark.ts MARK_PATH) on the dashboard's dark paper.
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

let out = CommandLine.arguments[1]
let size = 1024
let rings: [[(CGFloat, CGFloat)]] = [
    [(4.60, 70.39), (30.31, 97), (95.40, 97), (67.83, 41.85), (59.09, 46.22), (77.18, 82.41), (34.53, 56.46), (34.53, 23.58), (72.09, 12.36), (69.29, 3), (20.45, 17.59)],
    [(34.53, 87.23), (34.53, 63.32), (73.82, 87.23)],
    [(15.60, 67.71), (28.29, 25.45), (28.67, 25.33), (28.67, 81.24)],
]
let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
ctx.setFillColor(CGColor(srgbRed: 0x0C / 255.0, green: 0x0E / 255.0, blue: 0x12 / 255.0, alpha: 1))
ctx.fill(CGRect(x: 0, y: 0, width: size, height: size))
let k = CGFloat(size) * 0.56 / 100
let off = (CGFloat(size) - 100 * k) / 2
let path = CGMutablePath()
for ring in rings {
    for (i, p) in ring.enumerated() {
        // the mark's y runs down, CoreGraphics' runs up
        let q = CGPoint(x: off + p.0 * k, y: CGFloat(size) - (off + p.1 * k))
        if i == 0 { path.move(to: q) } else { path.addLine(to: q) }
    }
    path.closeSubpath()
}
ctx.addPath(path)
ctx.setFillColor(CGColor(srgbRed: 0xE9 / 255.0, green: 0xEB / 255.0, blue: 0xF1 / 255.0, alpha: 1))
ctx.fillPath(using: .evenOdd)
let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: out) as CFURL, UTType.png.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
precondition(CGImageDestinationFinalize(dest))
