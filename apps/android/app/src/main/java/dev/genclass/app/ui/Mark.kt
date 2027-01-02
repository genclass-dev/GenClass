// GenClass's mark, the wireframe G (telemetry-worker/src/mark.ts MARK_PATH: three rings filled even-odd), and Cluks's
// mark, the same G turned a quarter turn clockwise and nothing added. The port of Mark and MarkView in
// apps/ios/GenClass/UI/Theme.swift and of apps/ios/GenClass/UI/CluksMark.swift.
//
// Invariants:
// - One flat colour, and it never moves: no animation, no gradient, no part drawn on its own.
// - The shape is the logo's own points on a 100 by 100 square, scaled to the smaller side and centred, as on the
//   iPhone (and as res/drawable/ic_splash_mark.xml draws it). Cluks's turn is made on the points, so its bounds and
//   its touch area are the square's.
// - Decoration: neither has anything for TalkBack. The button or the text beside it says "GenClass" or "Cluks".

package dev.genclass.app.ui

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.min

/** The G's three rings, as x, y pairs on a 100 by 100 square (mark.ts MARK_PATH). */
private val rings: List<FloatArray> = listOf(
    floatArrayOf(4.60f, 70.39f, 30.31f, 97f, 95.40f, 97f, 67.83f, 41.85f, 59.09f, 46.22f, 77.18f, 82.41f, 34.53f, 56.46f, 34.53f, 23.58f, 72.09f, 12.36f, 69.29f, 3f, 20.45f, 17.59f),
    floatArrayOf(34.53f, 87.23f, 34.53f, 63.32f, 73.82f, 87.23f),
    floatArrayOf(15.60f, 67.71f, 28.29f, 25.45f, 28.67f, 25.33f, 28.67f, 81.24f),
)

/**
 * The rings' points on the 100 by 100 square, turned clockwise by `quarterTurns` quarter turns about its centre (Cluks's
 * mark is one). A quarter turn clockwise on the screen, where y grows down, takes (x, y) to (100 - y, x).
 */
fun markPoints(quarterTurns: Int = 0): List<FloatArray> {
    val turns = Math.floorMod(quarterTurns, 4)
    return rings.map { ring ->
        FloatArray(ring.size).also { out ->
            var i = 0
            while (i < ring.size) {
                var x = ring[i]
                var y = ring[i + 1]
                repeat(turns) {
                    val t = x
                    x = 100f - y
                    y = t
                }
                out[i] = x
                out[i + 1] = y
                i += 2
            }
        }
    }
}

/** The mark's outline in a box of `size`: scaled to the smaller side, centred, filled even-odd (markPoints). */
fun markPath(size: Size, quarterTurns: Int = 0): Path {
    val k = min(size.width, size.height) / 100f
    val dx = (size.width - 100f * k) / 2f
    val dy = (size.height - 100f * k) / 2f
    val p = Path()
    p.fillType = PathFillType.EvenOdd
    for (ring in markPoints(quarterTurns)) {
        var i = 0
        while (i < ring.size) {
            val qx = dx + ring[i] * k
            val qy = dy + ring[i + 1] * k
            if (i == 0) p.moveTo(qx, qy) else p.lineTo(qx, qy)
            i += 2
        }
        p.close()
    }
    return p
}

/** The mark as a Shape (to clip or fill a background with it). */
class MarkShape(private val quarterTurns: Int = 0) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline =
        Outline.Generic(markPath(size, quarterTurns))

    override fun equals(other: Any?): Boolean = other is MarkShape && other.quarterTurns == quarterTurns

    override fun hashCode(): Int = quarterTurns
}

/** GenClass's mark in one colour (Swift's MarkView). Hidden from TalkBack. */
@Composable
fun Mark(modifier: Modifier = Modifier, size: Dp = 28.dp, color: Color = Theme.ink) {
    MarkDrawing(modifier, size, color, 0)
}

/** Cluks's mark: GenClass's G turned a quarter turn clockwise, one flat colour, still. Hidden from TalkBack. */
@Composable
fun CluksMark(modifier: Modifier = Modifier, size: Dp = 30.dp, color: Color = Theme.green) {
    MarkDrawing(modifier, size, color, 1)
}

@Composable
private fun MarkDrawing(modifier: Modifier, size: Dp, color: Color, quarterTurns: Int) {
    Spacer(
        modifier
            .size(size)
            .drawWithCache {
                val path = markPath(this.size, quarterTurns)
                onDrawBehind { drawPath(path, color) }
            },
    )
}
