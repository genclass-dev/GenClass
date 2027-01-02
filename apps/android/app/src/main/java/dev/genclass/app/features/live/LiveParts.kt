// What the Live tab and a visit's story share, and what lets a panel of many rows (a list of visits, a page of a
// visit's steps) be a lazy list: a panel drawn in parts, one part per item, the gaps between a page's blocks, the
// green "Live" word, and one answer's visits split into who is on the site now and who was before. The parts of
// LiveView.swift and VisitStoryView.swift that the iPhone draws with a VStack in a `.panel()`.
//
// Invariants:
// - A panel in parts looks like one `.panel()` (ui/Components.kt): the panel colour, a 1 dp hairline in the rule colour,
//   Theme.radius corners at its own top and bottom only, and no line where two parts meet. Flat, no shadow.
// - The page's blocks are Theme.gap apart and nothing is between the parts of one panel (the lazy list has no spacing
//   of its own; `Blocks` gives each block the space above it).
// - Each visit is listed once (a server that repeats one cannot make two rows, or two lazy items with one key), and a
//   visit is either on the site now or earlier, never both.
// - Nothing here asks the server or moves on its own.

package dev.genclass.app.features.live

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Sensors
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.Visit
import dev.genclass.app.core.VisitList
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.weight

/**
 * One part of a panel that runs over several lazy items: `top` is the panel's first part (its top corners and line),
 * `bottom` its last (its bottom corners and line); a part that is both is a whole panel. Draws behind the part and
 * fills the width; pad the content after it (14 dp at the sides, as `.panel()`).
 */
@Composable
internal fun Modifier.panelPart(top: Boolean, bottom: Boolean): Modifier {
    val c = Theme.colors
    return this
        .fillMaxWidth()
        .drawBehind {
            val r = Theme.radius.toPx()
            val line = 1.dp.toPx()
            // the panel's outline runs on past an edge this part shares with the next one and is cut there, so two
            // parts meet with no line between them and a rounded corner only where the panel itself starts or ends
            val run = r + line
            val y0 = if (top) 0f else -run
            val y1 = if (bottom) size.height else size.height + run
            clipRect {
                drawRoundRect(c.panel, topLeft = Offset(0f, y0), size = Size(size.width, y1 - y0), cornerRadius = CornerRadius(r))
                val half = line / 2
                drawRoundRect(
                    c.rule,
                    topLeft = Offset(half, y0 + half),
                    size = Size(size.width - line, y1 - y0 - line),
                    cornerRadius = CornerRadius(r - half),
                    style = Stroke(line),
                )
            }
        }
}

/**
 * The space above each block of a lazy page (a panel, however many items it takes, or a line of text): none above the
 * first, Theme.gap above every other (the iPhone's `VStack(spacing: Theme.gap)`). One per run of the list's builder.
 */
internal class Blocks {
    private var started = false

    /** the space above the next block */
    fun next(): Dp {
        if (!started) {
            started = true
            return 0.dp
        }
        return Theme.gap
    }
}

/** "Live" in green with its waves: said only while the last answer about who is on the site is fresh. */
@Composable
internal fun LiveLabel(modifier: Modifier = Modifier) {
    Row(modifier, horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
        // the words say it; the waves are only the look
        Icon(Icons.Outlined.Sensors, contentDescription = null, tint = Theme.green, modifier = Modifier.size(14.dp))
        Text("Live", style = Theme.type.caption.weight(FontWeight.SemiBold), color = Theme.green, maxLines = 1)
    }
}

/**
 * One answer's visits as the Live tab lists them: each visit once (the server's order), those on the site now
 * (`VisitList.liveVisits`), and the earlier ones, the first 30. Without Live Watch (`live` null) every visit is earlier.
 */
internal class LiveLists(list: VisitList) {
    val all: List<Visit> = list.visits.distinctBy { it.rec }
    private val on: Set<String>? = list.live?.toSet()
    val live: List<Visit> = if (on == null) emptyList() else all.filter { it.rec in on }
    val earlier: List<Visit> = all.filter { on == null || it.rec !in on }.take(30)
}
