// A dashboard page as one lazy list: the port of the iPhone dashboard's VStack(spacing: Theme.gap) in a ScrollView
// (apps/ios/GenClass/Features/AppDetail/AppDashboard.swift). Things sit one under the other, Theme.gap apart, and a
// panel whose rows can be many (visits, problems, pages and their timings) is laid out a row at a time, so a long list
// is composed only as far as it is on screen. Also the clock of a line that ages by itself ("Updated 3 min ago").
//
// Invariants:
// - Blocks are Theme.gap apart, as in the iPhone's VStack; the first one has no gap above it (the list's own padding,
//   PagePadding, is the page's margin).
// - A panel split into rows looks exactly like one panel (Modifier.panel): one flat fill, one hairline, rounded at its
//   two ends only, 14 dp inside, and between its rows the iPhone's spacing and a divider.
// - Item keys are made here from the caller's fixed names and the rows' positions, never from the server's text, so an
//   answer that names two rows the same can never make two keys equal (a LazyColumn throws on that).
// - Nothing here moves on its own: no animation, no timer, except `agingNow`, which wakes only while its page is the
//   one on screen and the app is in front, and changes the words of one line when they change.

package dev.genclass.app.features.appdetail

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.HorizontalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import dev.genclass.app.ui.LocalTabInFront
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.isAppInFront
import kotlinx.coroutines.delay
import java.time.Duration
import java.time.Instant

/** the space inside a panel (Modifier.panel's default) */
private val PanelPadding = 14.dp

/**
 * Builds a page in a LazyColumn's content: `block` for one thing (a panel, a notice, a line), `panel` for a panel whose
 * rows are each an item. Make one per build of the list (`LazyColumn { val page = PageList(this); ... }`): it counts
 * what it has placed, to leave no gap above the first.
 */
internal class PageList(private val scope: LazyListScope) {
    private var placed = 0

    private fun gapAbove(): Dp = if (placed++ == 0) 0.dp else Theme.gap

    /** One thing on the page, Theme.gap under the one before (and `extraTop` more: the iPhone's `.padding(.top, 6)`). */
    fun block(key: String, extraTop: Dp = 0.dp, content: @Composable () -> Unit) {
        val top = gapAbove() + extraTop
        scope.item(key = key, contentType = "block") {
            Box(Modifier.fillMaxWidth().padding(top = top)) { content() }
        }
    }

    /**
     * A panel of `rows`, each row its own item: `header` (a section label) first, `footer` last, `spacing` between them
     * as the iPhone's VStack(spacing:) has it, and between two rows that spacing, a divider and the spacing again. Keys
     * are `key` and the row's position. Nothing is placed for a panel with nothing in it.
     */
    fun <T> panel(
        key: String,
        rows: List<T>,
        spacing: Dp = 4.dp,
        header: (@Composable () -> Unit)? = null,
        footer: (@Composable () -> Unit)? = null,
        row: @Composable (T) -> Unit,
    ) {
        val count = (if (header != null) 1 else 0) + rows.size + (if (footer != null) 1 else 0)
        if (count == 0) return
        val top = gapAbove()
        val last = count - 1
        var at = 0
        if (header != null) {
            val i = at++
            scope.item(key = "$key|head", contentType = "panel-head") {
                PanelSegment(top, first = i == 0, last = i == last) { header() }
            }
        }
        rows.forEachIndexed { n, r ->
            val i = at++
            val lead = when {
                i == 0 -> Lead.None
                n == 0 -> Lead.Space
                else -> Lead.Divider
            }
            scope.item(key = "$key|$n", contentType = "panel-row") {
                PanelSegment(top, first = i == 0, last = i == last) {
                    Column(Modifier.fillMaxWidth()) {
                        LeadIn(lead, spacing)
                        row(r)
                    }
                }
            }
        }
        if (footer != null) {
            val i = at++
            scope.item(key = "$key|foot", contentType = "panel-foot") {
                PanelSegment(top, first = i == 0, last = i == last) {
                    Column(Modifier.fillMaxWidth()) {
                        LeadIn(if (i == 0) Lead.None else Lead.Space, spacing)
                        footer()
                    }
                }
            }
        }
    }
}

/** What comes above a part of a split panel: nothing (its first), the panel's spacing, or spacing, divider, spacing. */
private enum class Lead { None, Space, Divider }

@Composable
private fun LeadIn(lead: Lead, spacing: Dp) {
    when (lead) {
        Lead.None -> Unit
        Lead.Space -> Spacer(Modifier.height(spacing))
        Lead.Divider -> {
            Spacer(Modifier.height(spacing))
            HorizontalDivider(color = Theme.rule)
            Spacer(Modifier.height(spacing))
        }
    }
}

/** One part of a split panel: the panel's fill and hairline, its ends rounded only where the panel starts and ends. */
@Composable
private fun PanelSegment(gapAbove: Dp, first: Boolean, last: Boolean, content: @Composable () -> Unit) {
    val c = Theme.colors
    Box(
        Modifier
            .fillMaxWidth()
            .padding(top = if (first) gapAbove else 0.dp)
            .segment(first, last, c.panel, c.rule)
            .padding(
                start = PanelPadding,
                end = PanelPadding,
                top = if (first) PanelPadding else 0.dp,
                bottom = if (last) PanelPadding else 0.dp,
            ),
    ) { content() }
}

/**
 * Draws a slice of a panel: the panel's rounded rectangle, made taller than the slice where the panel goes on (above a
 * row that is not the first, below one that is not the last) and cut to the slice, so its corners and its top or bottom
 * line show only at the panel's two ends and the sides run on from slice to slice.
 */
private fun Modifier.segment(first: Boolean, last: Boolean, fill: Color, line: Color): Modifier = this.drawBehind {
    val r = Theme.radius.toPx()
    val s = 1.dp.toPx()
    val over = r + s + 1f
    val top = if (first) 0f else -over
    val bottom = if (last) size.height else size.height + over
    clipRect(0f, 0f, size.width, size.height) {
        drawRoundRect(fill, topLeft = Offset(0f, top), size = Size(size.width, bottom - top), cornerRadius = CornerRadius(r, r))
        drawRoundRect(
            line,
            topLeft = Offset(s / 2, top + s / 2),
            size = Size(size.width - s, bottom - top - s),
            cornerRadius = CornerRadius(r - s / 2, r - s / 2),
            style = Stroke(s),
        )
    }
}

/**
 * The time now, for a line that ages by itself ("Updated 3 min ago", "Last page load 3 min ago"; Swift's
 * TimelineView(.periodic)): worked out again every `every` while this page is the one on screen and the app is in
 * front, and at once when it is again. It is never earlier than the moment of drawing, so a count that just arrived is
 * never older than now. A Text given the same words again is not redrawn.
 */
@Composable
internal fun agingNow(every: Duration): Instant {
    val shown = LocalTabInFront.current && isAppInFront()
    var tick by remember { mutableStateOf(Instant.now()) }
    LaunchedEffect(shown, every) {
        if (!shown) return@LaunchedEffect
        tick = Instant.now()
        val wait = every.toMillis().coerceAtLeast(1_000)
        while (true) {
            delay(wait)
            tick = Instant.now()
        }
    }
    return maxOf(tick, Instant.now())
}
