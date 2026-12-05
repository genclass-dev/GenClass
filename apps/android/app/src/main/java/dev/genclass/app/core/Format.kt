// Numbers, times and lengths as the screens write them. Pure; no state. Where the dashboard writes the same number,
// this writes it the same way (telemetry-worker/src/pages.ts). The port of apps/ios/GenClass/Core/Format.swift.
//
// Invariants:
// - The words are English whatever the phone's language, as on the iPhone. A whole number is grouped the phone's way
//   (Format.number, as Swift's .formatted() does); a decimal ("1.3 s", "99.7%") always has a point, as Swift's
//   String(format:) writes it.
// - A decimal is rounded as C's printf rounds (the exact binary value, a tie to even), so the phone and the iPhone
//   write the same digits for the same number.

package dev.genclass.app.core

import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import java.text.DecimalFormatSymbols
import java.text.NumberFormat
import java.time.Duration
import java.time.Instant
import kotlin.math.abs
import kotlin.math.floor

object Format {
    /** 1,234 */
    fun number(n: Int): String = NumberFormat.getIntegerInstance().apply { isGroupingUsed = true }.format(n.toLong())

    /** 12.3K, 3.4M: for a small tile where the full number does not fit (two or three significant digits). */
    fun short(n: Int): String {
        if (n < 10_000) return number(n)
        val r = BigDecimal(n).round(MathContext(3, RoundingMode.HALF_EVEN))
        val digits = r.precision() - r.scale()
        val group = minOf(4, (digits - 1) / 3)
        var scaled = r.movePointLeft(3 * group).stripTrailingZeros()
        if (scaled.precision() < 2) scaled = scaled.setScale(scaled.scale() + 2 - scaled.precision())
        if (scaled.scale() < 0) scaled = scaled.setScale(0)
        val point = DecimalFormatSymbols.getInstance().decimalSeparator
        return scaled.toPlainString().replace('.', point) + listOf("", "K", "M", "B", "T")[group]
    }

    /** "1 problem", "12 problems" */
    fun plural(n: Int, one: String, many: String): String = number(n) + " " + (if (n == 1) one else many)

    /** "3 min ago", "just now", "2 days ago" */
    fun ago(date: Instant?, now: Instant = Instant.now()): String {
        if (date == null) return "never"
        // whole seconds, cut toward zero as Swift's Int(TimeInterval) is, in a Long as Swift's 64-bit Int: a Duration
        // never overflows (toEpochMilli can for a far year), and a span past 68 years is never wrapped to "just now"
        val d = Duration.between(date, now)
        val s = if (d.isNegative && d.nano > 0) d.seconds + 1 else d.seconds
        if (s < 45) return "just now"
        if (s < 3600) return "${maxOf(1L, s / 60)} min ago"
        if (s < 86_400) return plural((s / 3600).toInt(), "hour", "hours") + " ago"
        return plural(minOf(Int.MAX_VALUE.toLong(), s / 86_400).toInt(), "day", "days") + " ago"
    }

    /** "45 s", "3 min 20 s", "1 h 4 min" */
    fun length(ms: Int): String {
        val s = ms / 1000
        if (s < 60) return "$s s"
        if (s < 3600) return if (s % 60 == 0) "${s / 60} min" else "${s / 60} min ${s % 60} s"
        return "${s / 3600} h ${(s % 3600) / 60} min"
    }

    /** "0:07", "12:41": a moment of a visit, from its start. */
    fun clock(ms: Int): String {
        val s = ms / 1000
        val sec = s % 60
        return "${s / 60}:" + (if (sec in 0..9) "0$sec" else "$sec")
    }

    /** "1.3 s", "240 ms": a paint timing. */
    fun paint(ms: Int): String = if (ms >= 1000) fixed(ms.toDouble() / 1000, 1) + " s" else "$ms ms"

    /**
     * "12%", "under 1%", "99.7%": a whole number, except that a share above 99.5% that is not all of it keeps one
     * decimal, cut down (pages.ts share()), so 997 of 1,000 never reads as 100%.
     */
    fun percent(part: Int, whole: Int): String {
        if (whole <= 0) return "0%"
        // the same operations in the same order as share(), so the phone and the page round alike
        val p = 100 * part.toDouble() / whole.toDouble()
        if (p > 0 && p < 1) return "under 1%"
        if (p > 99.5 && part < whole) return fixed(floor(p * 10) / 10, 1) + "%"
        return "${p.roundedAway().toLong()}%"
    }

    /** "↑ 12 vs the previous 7 days", "same as the 24 hours before", or null when there is nothing to compare. */
    fun change(now: Int, before: Int?, range: StatsRange): String? {
        if (before == null) return null
        if (before == 0 && now == 0) return null
        if (before == 0) return "none in " + range.before
        val d = now - before
        if (d == 0) return "same as " + range.before
        return (if (d > 0) "↑ " else "↓ ") + number(abs(d)) + " vs " + range.before
    }

    /** `x` with `places` decimals and a point, as C's "%.1f" writes it (the exact value, a tie to even). */
    internal fun fixed(x: Double, places: Int): String {
        if (!x.isFinite()) return x.toString()
        return BigDecimal(x).setScale(places, RoundingMode.HALF_EVEN).toPlainString()
    }
}
