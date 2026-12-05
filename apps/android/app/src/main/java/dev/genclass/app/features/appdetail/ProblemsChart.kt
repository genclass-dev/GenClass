// The dashboard's chart of problems over time (telemetry-worker/src/pages.ts trend), drawn flat on a Canvas: a bar per
// hour (the last 24 hours) or per day (7 or 30 days), stacked by kind in the chart's kind colours, the measured checks
// as a slot of their own, gridlines with their counts on the leading side, a few hours or days under the bars, and a
// legend of the slots shown. The port of ProblemsChart in apps/ios/GenClass/Features/AppDetail/AppDashboard.swift,
// where Swift Charts draws it.
//
// Invariants:
// - The numbers are the series' own: in each bucket the model's kinds in Kinds.order, then "other" (found but in no kind
//   the chart has a colour for, or sent without its kinds: a plan's limit keeps how many, not which), then the measured
//   checks, never folded into a kind. Nothing is added up across apps.
// - Hour buckets are UTC hours shown in the phone's time; day buckets are already the phone's calendar days
//   (SeriesPoint.date), so a day's bar sits on its own date, as on the dashboard.
// - Flat colours from the Theme (Theme.kind, ink2 for the checks), no gradient, nothing moves.
// - A strange series (a date far away, a bucket sent twice, no dates at all) draws something plain and never throws.
// - TalkBack reads the chart as one sentence: the slots with their totals, and the busiest hour or day.

package dev.genclass.app.features.appdetail

import android.text.format.DateFormat
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import dev.genclass.app.core.AppStats
import dev.genclass.app.core.Kinds
import dev.genclass.app.core.StatsRange
import dev.genclass.app.ui.DateWords
import dev.genclass.app.ui.GenClassColors
import dev.genclass.app.ui.Theme
import dev.genclass.app.ui.kind
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToLong

/** the most hours or days one chart lays out; a series spread wider than this (a far date) is cut at it */
private const val MOST_UNITS = 2_000L

/** One bucket's bar: where it sits (hours or days from the first bucket), its moment, and its slots from the bottom up. */
internal class ChartBar(val x: Long, val at: Instant, val parts: List<Pair<String, Long>>) {
    val total: Long = parts.sumOf { it.second }
}

/**
 * What the chart draws, worked out once from the numbers: `units` hours or days from the first bucket to the last, the
 * bars, the slots present (in stacking order, for the legend) with their totals, the count axis (0 to `top` in steps,
 * about three, as Swift Charts' `.automatic(desiredCount: 3)`), and the hours or days named under the bars (about four).
 */
internal class ChartModel(
    val hourly: Boolean,
    val units: Long,
    val bars: List<ChartBar>,
    val slots: List<String>,
    val totals: Map<String, Long>,
    val top: Long,
    val yTicks: List<Long>,
    val xTicks: List<Pair<Long, Instant>>,
)

internal object ChartMath {
    /** The slots in stacking order, from the bottom: the model's kinds, then "other", then "checks". */
    val slotOrder: List<String> get() = Kinds.order + listOf("other", "checks")

    /** The chart of `stats`' series in `zone`, or null when no bucket has a date (or the series cannot be read). */
    fun model(stats: AppStats, zone: ZoneId): ChartModel? = try {
        build(stats, zone)
    } catch (e: Exception) {
        null
    }

    private fun build(stats: AppStats, zone: ZoneId): ChartModel? {
        val hourly = stats.range == StatsRange.Day
        val dated = stats.series.mapNotNull { p -> p.date?.let { it to p } }
        if (dated.isEmpty()) return null
        val first = dated.minOf { it.first }
        val firstDay = first.atZone(zone).toLocalDate()

        fun unitOf(at: Instant): Long =
            if (hourly) ChronoUnit.HOURS.between(first, at) else ChronoUnit.DAYS.between(firstDay, at.atZone(zone).toLocalDate())

        fun instantOf(x: Long): Instant =
            if (hourly) first.plus(x, ChronoUnit.HOURS) else firstDay.plusDays(x).atStartOfDay(zone).toInstant()

        val units = (dated.maxOf { unitOf(it.first) } + 1).coerceIn(1L, MOST_UNITS)
        val order = slotOrder
        val other = order.indexOf("other")
        val checks = order.indexOf("checks")
        // a bucket sent twice (or two that fall on one hour or day) stacks on one bar, as Swift Charts stacks them
        val sums = LinkedHashMap<Long, LongArray>()
        for ((at, p) in dated) {
            val x = unitOf(at)
            if (x < 0 || x >= units) continue
            val a = sums.getOrPut(x) { LongArray(order.size) }
            var named = 0L
            Kinds.order.forEachIndexed { i, k ->
                val n = (p.kinds[k] ?: 0).toLong()
                named += n
                a[i] += n
            }
            a[other] += max(0L, p.found - named)
            a[checks] += p.checks.toLong()
        }
        val bars = sums.entries.sortedBy { it.key }.mapNotNull { (x, a) ->
            val parts = order.indices.filter { a[it] > 0 }.map { order[it] to a[it] }
            if (parts.isEmpty()) null else ChartBar(x, instantOf(x), parts)
        }
        val totals = LinkedHashMap<String, Long>()
        for (s in order) {
            val t = bars.sumOf { b -> b.parts.firstOrNull { it.first == s }?.second ?: 0L }
            if (t > 0) totals[s] = t
        }
        val most = bars.maxOfOrNull { it.total } ?: 0L
        val step = niceStep(most, 3)
        val top = max(step, ((most + step - 1) / step) * step)
        val yTicks = (0L..(top / step)).map { it * step }
        val xTicks = xTicks(hourly, units, first, firstDay, zone).map { it to instantOf(it) }
        return ChartModel(hourly, units, bars, totals.keys.toList(), totals, top, yTicks, xTicks)
    }

    /** A round step (1, 2 or 5 times a power of ten) that cuts 0 to `most` into about `desired` steps; at least 1. */
    fun niceStep(most: Long, desired: Int): Long {
        if (most <= 0 || desired <= 0) return 1
        val rough = most.toDouble() / desired
        val mag = 10.0.pow(floor(log10(rough)))
        val norm = rough / mag
        val nice = (if (norm <= 1.0) 1.0 else if (norm <= 2.0) 2.0 else if (norm <= 5.0) 5.0 else 10.0) * mag
        return max(1L, nice.roundToLong())
    }

    /**
     * The hours or days named under the bars, about four: every 1, 2, 3, 6 or 12 hours on the phone's clock (0:00,
     * 6:00, 12:00, 18:00 for a day), or every 1, 2, 3, 7 or 14 days from the first.
     */
    private fun xTicks(hourly: Boolean, units: Long, first: Instant, firstDay: LocalDate, zone: ZoneId): List<Long> {
        val steps = if (hourly) longArrayOf(1, 2, 3, 6, 12, 24, 48, 72, 168, 336, 720) else longArrayOf(1, 2, 3, 7, 14, 28, 56, 112, 224, 364, 728)
        val step = steps.firstOrNull { (units + it - 1) / it <= 5 } ?: max(1L, (units + 4) / 5)
        val out = ArrayList<Long>()
        for (x in 0 until units) {
            val on = if (!hourly) {
                x % step == 0L
            } else {
                val t = first.plus(x, ChronoUnit.HOURS).atZone(zone)
                if (step < 24) t.hour % step == 0L else t.hour == 0 && ChronoUnit.DAYS.between(firstDay, t.toLocalDate()) % (step / 24) == 0L
            }
            if (on) out.add(x)
        }
        return out.ifEmpty { listOf(0L) }
    }

    /** A slot's name in the legend and for TalkBack: a kind's own name, "Other", or "Measured checks". */
    fun name(slot: String): String = when (slot) {
        "other" -> "Other"
        "checks" -> "Measured checks"
        else -> Kinds.type(slot).name
    }
}

/** A slot's colour: the measured checks in ink2, a kind in its chart colour, anything else in the chart's "other". */
private fun GenClassColors.slot(slot: String): Color = if (slot == "checks") ink2 else kind(slot)

/** An hour as Swift's `.dateTime.hour()` writes it on this phone ("3 PM", or "15" on a 24-hour clock); "" if it cannot. */
private class HourWords(h24: Boolean, locale: Locale, zone: ZoneId) {
    private val format: SimpleDateFormat? = try {
        SimpleDateFormat(DateFormat.getBestDateTimePattern(locale, if (h24) "H" else "h"), locale).apply { timeZone = TimeZone.getTimeZone(zone) }
    } catch (e: Exception) {
        null
    }

    fun of(at: Instant): String = try {
        format?.format(Date.from(at)) ?: ""
    } catch (e: Exception) {
        ""
    }
}

/** A count as the axis writes it ("1,200"), for a Long. */
private fun axisNumber(n: Long): String = NumberFormat.getIntegerInstance().apply { isGroupingUsed = true }.format(n)

/** "Problems per day, by kind: Stale data 12, Measured checks 3. The most in one day: 9, on Dec 3." */
private fun describe(model: ChartModel, hours: HourWords, zone: ZoneId, locale: Locale): String {
    val unit = if (model.hourly) "hour" else "day"
    val kinds = model.slots.joinToString(", ") { ChartMath.name(it) + " " + axisNumber(model.totals[it] ?: 0L) }
    var s = "Problems per $unit"
    if (kinds.isNotEmpty()) s += ", by kind: $kinds"
    s += "."
    val most = model.bars.maxByOrNull { it.total }
    if (most != null) {
        val at = if (model.hourly) hours.of(most.at) else DateWords.monthDay(most.at, zone, locale)
        if (at.isNotEmpty()) s += " The most in one $unit: " + axisNumber(most.total) + (if (model.hourly) ", at " else ", on ") + at + "."
    }
    return s
}

/**
 * The chart, filling the size its modifier gives (the overview gives it 170 dp, as the iPhone's frame): the bars and
 * their axes, then the legend under them.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ProblemsChart(stats: AppStats, modifier: Modifier = Modifier) {
    val c = Theme.colors
    val context = LocalContext.current
    val locale = Locale.getDefault()
    val zone = ZoneId.systemDefault()
    val h24 = DateFormat.is24HourFormat(context)
    val model = remember(stats, zone) { ChartMath.model(stats, zone) }
    if (model == null) {
        Spacer(modifier)
        return
    }
    val hours = remember(h24, locale, zone) { HourWords(h24, locale, zone) }
    val words = remember(model, hours) {
        model.xTicks.map { (_, at) -> if (model.hourly) hours.of(at) else DateWords.monthDay(at, zone, locale) }
    }
    val description = remember(model, hours) { describe(model, hours, zone, locale) }
    val style = Theme.type.caption2
    val measurer = rememberTextMeasurer()
    val yLabels = remember(model, style, measurer) { model.yTicks.map { measurer.measure(axisNumber(it), style, maxLines = 1) } }
    val xLabels = remember(words, style, measurer) { words.map { measurer.measure(it, style, maxLines = 1) } }

    Column(
        modifier.clearAndSetSemantics { contentDescription = description },
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Canvas(Modifier.fillMaxWidth().weight(1f)) {
            val gap = 6.dp.toPx()
            val line = 1.dp.toPx()
            val labelHeight = (yLabels.firstOrNull()?.size?.height ?: 0).toFloat()
            val gutter = (yLabels.maxOfOrNull { it.size.width } ?: 0) + gap
            val plotTop = labelHeight / 2
            val plotBottom = size.height - (xLabels.maxOfOrNull { it.size.height } ?: 0) - 4.dp.toPx()
            val plotLeft = gutter
            val plotWidth = size.width - plotLeft
            if (plotBottom <= plotTop || plotWidth <= 0f) return@Canvas
            val perCount = (plotBottom - plotTop) / model.top.toFloat()

            // gridlines behind the bars, their counts at the leading side
            model.yTicks.forEachIndexed { i, v ->
                val y = plotBottom - v * perCount
                drawLine(c.rule, Offset(plotLeft, y), Offset(size.width, y), strokeWidth = line)
                val l = yLabels[i]
                drawText(l, color = c.ink3, topLeft = Offset(gutter - gap - l.size.width, y - l.size.height / 2f))
            }

            // the bars, stacked from the bottom in slot order
            val unitWidth = plotWidth / model.units.toFloat()
            val barGap = min(unitWidth * 0.25f, 4.dp.toPx())
            val barWidth = max(1f, unitWidth - barGap)
            for (b in model.bars) {
                val x = plotLeft + b.x * unitWidth + barGap / 2
                var base = plotBottom
                for ((s, n) in b.parts) {
                    val h = max(1f, n * perCount)
                    drawRect(c.slot(s), topLeft = Offset(x, base - h), size = Size(barWidth, h))
                    base -= h
                }
            }

            // the hours or days under the bars, from their bar's leading edge; one that would touch the one before is left out
            var lastRight = Float.NEGATIVE_INFINITY
            model.xTicks.forEachIndexed { i, (x, _) ->
                val l = xLabels[i]
                if (l.size.width == 0) return@forEachIndexed
                val left = min(plotLeft + x * unitWidth, size.width - l.size.width)
                if (left < lastRight + gap) return@forEachIndexed
                drawText(l, color = c.ink3, topLeft = Offset(left, plotBottom + 4.dp.toPx()))
                lastRight = left + l.size.width
            }
        }
        if (model.slots.isNotEmpty()) {
            FlowRow(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                for (s in model.slots) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        Box(Modifier.size(8.dp).background(c.slot(s), CircleShape))
                        Text(ChartMath.name(s), style = Theme.type.caption, color = c.ink2, maxLines = 1)
                    }
                }
            }
        }
    }
}
