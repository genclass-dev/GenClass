// The UI kit's rules that hold without a screen: the colours are the iPhone's exactly, a status is coloured by degree
// and a waiting app in ink3, the kinds' colours follow Kinds.order, the text sizes, Cluks's mark is the G turned a
// quarter turn clockwise (and the opening screen's drawable is the same G), and how far a number shrinks to fit.

package dev.genclass.app

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import dev.genclass.app.core.Verdict
import dev.genclass.app.ui.DarkColors
import dev.genclass.app.ui.GenClassColors
import dev.genclass.app.ui.GenClassType
import dev.genclass.app.ui.LightColors
import dev.genclass.app.ui.fitScale
import dev.genclass.app.ui.kind
import dev.genclass.app.ui.markPoints
import dev.genclass.app.ui.status
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

private fun hex(c: Color): String = String.format("%06X", c.toArgb() and 0xFFFFFF)

class ThemeTests {
    /** Theme.swift's `Color(light:dark:)` values, word for word. */
    @Test fun coloursAreTheIphones() {
        val expected = mapOf<String, Pair<String, String>>(
            "paper" to ("FAF8F4" to "0C0E12"),
            "panel" to ("FFFFFF" to "14171D"),
            "panel2" to ("F3F0E9" to "1B1F27"),
            "ink" to ("15171F" to "E9EBF1"),
            "ink2" to ("4A4E5C" to "AEB4C2"),
            "ink3" to ("5F6473" to "8B92A2"),
            "rule" to ("E6E2D9" to "222731"),
            "green" to ("0A6A49" to "3DDC97"),
            "greenTint" to ("E9F2EC" to "10241B"),
            "onGreen" to ("FAF8F4" to "0C0E12"),
            "amber" to ("8A5A00" to "E0A63C"),
            "red" to ("B53A25" to "FF8A70"),
            "redTint" to ("FBEDE9" to "2A1511"),
            "bar" to ("A9ACB6" to "8B92A2"),
            "kindOther" to ("7C7D74" to "88897F"),
        )
        fun of(c: GenClassColors, name: String): Color = when (name) {
            "paper" -> c.paper
            "panel" -> c.panel
            "panel2" -> c.panel2
            "ink" -> c.ink
            "ink2" -> c.ink2
            "ink3" -> c.ink3
            "rule" -> c.rule
            "green" -> c.green
            "greenTint" -> c.greenTint
            "onGreen" -> c.onGreen
            "amber" -> c.amber
            "red" -> c.red
            "redTint" -> c.redTint
            "bar" -> c.bar
            "kindOther" -> c.kindOther
            else -> error(name)
        }
        for ((name, v) in expected) {
            assertEquals("$name light", v.first, hex(of(LightColors, name)))
            assertEquals("$name dark", v.second, hex(of(DarkColors, name)))
        }
        assertEquals(listOf("2470D6", "D4502B", "1388AD", "A86C00", "A04FB5"), LightColors.kinds.map(::hex))
        assertEquals(listOf("3987E5", "E8552F", "2AA3C7", "C98500", "B964C9"), DarkColors.kinds.map(::hex))
        // flat: every colour fully opaque
        for (c in listOf(LightColors, DarkColors)) {
            for (name in expected.keys) assertEquals(1f, of(c, name).alpha)
        }
    }

    @Test fun statusByDegreeWaitingInInk3() {
        for (c in listOf(LightColors, DarkColors)) {
            assertEquals(c.green, c.status(Verdict.Level.Ok))
            assertEquals(c.ink, c.status(Verdict.Level.Minor))
            assertEquals(c.amber, c.status(Verdict.Level.Warn))
            assertEquals(c.red, c.status(Verdict.Level.Bad))
            assertEquals(c.ink3, c.status(Verdict.waitingForFirstLoad))
            assertEquals(c.red, c.status(Verdict(Verdict.Level.Bad, "Critical", "")))
        }
    }

    @Test fun kindColoursFollowKindsOrder() {
        assertEquals(LightColors.kinds[0], LightColors.kind("duplicate"))
        assertEquals(LightColors.kinds[1], LightColors.kind("stale"))
        assertEquals(DarkColors.kinds[4], DarkColors.kind("conflict"))
        assertEquals(LightColors.kindOther, LightColors.kind("image-broken"))
        assertEquals(LightColors.kindOther, LightColors.kind(""))
    }

    @Test fun textSizes() {
        assertEquals(16.sp, GenClassType.body.fontSize)
        assertEquals(12.sp, GenClassType.caption.fontSize)
        // the iPhone's weights: the titles are regular (a screen asks for .weight(.semibold) where Swift does), headline is semibold
        for (t in listOf(GenClassType.largeTitle, GenClassType.title, GenClassType.title2, GenClassType.title3, GenClassType.body)) {
            assertEquals(FontWeight.Normal, t.fontWeight)
        }
        assertEquals(FontWeight.SemiBold, GenClassType.headline.fontWeight)
        assertEquals(GenClassType.body, GenClassType.material.bodyLarge)
        assertEquals(GenClassType.headline, GenClassType.material.titleMedium)
    }
}

class MarkTests {
    @Test fun cluksIsTheGTurnedAQuarterClockwise() {
        val g = markPoints(0)
        val cluks = markPoints(1)
        assertEquals(3, g.size)
        for ((ring, turned) in g.zip(cluks)) {
            var i = 0
            while (i < ring.size) {
                assertEquals(100f - ring[i + 1], turned[i], 1e-4f)
                assertEquals(ring[i], turned[i + 1], 1e-4f)
                i += 2
            }
        }
        // the top of the square goes to its right side
        for (ring in cluks) for (v in ring.toList()) assertTrue(v in 0f..100f)
        // four quarter turns are the G again
        for ((a, b) in g.zip(markPoints(4))) assertArrayEquals(a, b, 1e-4f)
    }

    /** res/drawable/ic_splash_mark.xml draws the same G as Mark. */
    @Test fun openingScreenIsTheSameG() {
        val xml = File("src/main/res/drawable/ic_splash_mark.xml").readText()
        val data = Regex("pathData=\"([^\"]+)\"").find(xml)!!.groupValues[1]
        val rings = data.split("Z").map { it.trim() }.filter { it.isNotEmpty() }.map { ring ->
            Regex("-?[0-9.]+").findAll(ring).map { it.value.toFloat() }.toList().toFloatArray()
        }
        val g = markPoints(0)
        assertEquals(g.size, rings.size)
        for ((a, b) in g.zip(rings)) assertArrayEquals(a, b, 1e-4f)
    }
}

class FitTests {
    @Test fun shrinksToSixtyPercentThenCuts() {
        assertEquals(1f, fitScale(80, 100, 0.6f))
        assertEquals(1f, fitScale(100, 100, 0.6f))
        assertEquals(100f / 120f, fitScale(120, 100, 0.6f), 1e-6f)
        assertEquals(0.6f, fitScale(400, 100, 0.6f))
        assertEquals(1f, fitScale(0, 0, 0.6f))
    }
}
