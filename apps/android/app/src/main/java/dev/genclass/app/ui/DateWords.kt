// A date or a time as words on screen, in the phone's language and time zone: the port of Swift's `Date.formatted`
// calls the screens make (`.formatted(date: .abbreviated, time: .omitted)`, `.formatted(.dateTime.month(.abbreviated)
// .day())`, `.formatted(date: .omitted, time: .shortened)`). Kept apart from core/Format.kt, whose words are the
// same in every language.
//
// Invariants:
// - Never throws on a server's date: a date no calendar can write (a far year) gives "" and the screen says nothing.
// - The time follows the phone's 12 or 24 hour setting, as the iPhone's does.

package dev.genclass.app.ui

import android.content.Context
import android.text.format.DateFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Date
import java.util.Locale

object DateWords {
    /** "Dec 5, 2026": a day with its year (Swift's `.formatted(date: .abbreviated, time: .omitted)`). */
    fun date(at: Instant, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): String = try {
        DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale).withZone(zone).format(at)
    } catch (e: Exception) {
        ""
    }

    /** "Dec 5": a day without its year (Swift's `.formatted(.dateTime.month(.abbreviated).day())`). */
    fun monthDay(at: Instant, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): String = try {
        DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "MMMd"), locale).withZone(zone).format(at)
    } catch (e: Exception) {
        ""
    }

    /** "3:04 PM" or "15:04", as the phone is set (Swift's `.formatted(date: .omitted, time: .shortened)`). */
    fun time(context: Context, at: Instant): String = try {
        DateFormat.getTimeFormat(context).format(Date.from(at))
    } catch (e: Exception) {
        ""
    }
}
