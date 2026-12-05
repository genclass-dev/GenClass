// A JSON value read leniently, the way the genclass command reads genclass.dev's answers (packages/cli/src/api.mjs):
// a missing or mistyped field is null or zero, never a failed screen. The port of apps/ios/GenClass/Core/JSON.swift.
//
// Invariants:
// - Pure and immutable. Nothing here throws: text that is not JSON is `Json.Null`.
// - `count` is a whole number that is never negative, as the command's own count() is, and never above `Json.MOST`
//   (Swift's JSON.most): a number too big for an Int (1e300) is capped, never wrapped, and two counts add up within an
//   Int. Kotlin's Int is 32 bits where Swift's is 64, so the cap is 10^9 here (Swift: 10^15); a sum of more than two
//   counts is made in Long (see Models.kt).
// - Text is read by org.json (the platform's on a phone, the same library on the JVM in the tests), held to JSON at
//   the top as JSONSerialization is: a bare word ("not json") or anything after the value makes the whole text Null.
// - A cut (`text`, `prefix`) never splits a character: it counts what a person sees as one, as Swift's String does.

package dev.genclass.app.core

import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.text.BreakIterator
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.sign
import kotlin.math.truncate

sealed class Json {
    data object Null : Json()
    data class Bool(val value: Boolean) : Json()
    data class Num(val value: Double) : Json()
    data class Str(val value: String) : Json()
    data class Arr(val list: List<Json>) : Json()
    data class Obj(val map: Map<String, Json>) : Json()

    /** The value at `key` of an object; Null for anything else or a key it does not have. */
    operator fun get(key: String): Json = (this as? Obj)?.map?.get(key) ?: Null

    /** The value at `index` of an array; Null for anything else or an index it does not have. */
    operator fun get(index: Int): Json = (this as? Arr)?.list?.getOrNull(index) ?: Null

    val isNull: Boolean get() = this == Null

    /** A string as it was sent, or null for anything else. */
    val string: String? get() = (this as? Str)?.value

    /** A string cut to `max` characters, or null when there is none or it is empty. */
    fun text(max: Int = 200): String? {
        val s = string
        if (s.isNullOrEmpty()) return null
        return prefix(s, max)
    }

    /** A finite number, or null. */
    val number: Double? get() = (this as? Num)?.value?.takeIf { it.isFinite() }

    /** A whole number that is never negative and never above `MOST`; zero for anything that is not a number. */
    val count: Int get() = number?.let { whole(it) } ?: 0

    /** A whole number, or null when the server sent none (a limit that does not apply). */
    val countOrNil: Int? get() = if (number == null) null else count

    /** True only for a JSON true. */
    val flag: Boolean get() = (this as? Bool)?.value == true

    val items: List<Json> get() = (this as? Arr)?.list ?: emptyList()

    val fields: Map<String, Json> get() = (this as? Obj)?.map ?: emptyMap()

    /** An ISO 8601 time, with or without fractions of a second, an hour bucket or a day (Dates.parse). */
    val date: Instant? get() = string?.let { Dates.parse(it) }

    /** This object without one of its keys. */
    fun without(key: String): Json = if (this is Obj) Obj(map - key) else this

    /** This value as JSON text, for a request body and the disk copy. */
    fun encode(): String = StringBuilder().also { write(it) }.toString()

    private fun write(out: StringBuilder) {
        when (this) {
            Null -> out.append("null")
            is Bool -> out.append(if (value) "true" else "false")
            is Num -> when {
                !value.isFinite() -> out.append("null")
                value == truncate(value) && abs(value) < 1e15 -> out.append(value.toLong())
                else -> out.append(value.toString())
            }
            is Str -> quote(value, out)
            is Arr -> {
                out.append('[')
                list.forEachIndexed { i, v ->
                    if (i > 0) out.append(',')
                    v.write(out)
                }
                out.append(']')
            }
            is Obj -> {
                out.append('{')
                var first = true
                for ((k, v) in map) {
                    if (!first) out.append(',')
                    first = false
                    quote(k, out)
                    out.append(':')
                    v.write(out)
                }
                out.append('}')
            }
        }
    }

    companion object {
        /**
         * The largest count read from an answer (Swift's JSON.most): far above any real count of a period, and small
         * enough that two of them add up to an Int (Kotlin's Int is 32 bits; Swift's 10^15 does not fit in one).
         */
        const val MOST: Int = 1_000_000_000

        /** A finite number as a count (Swift's JSON.whole): rounded (a half away from zero), never negative, never above `MOST`. */
        fun whole(n: Double): Int {
            if (!n.isFinite() || n <= 0) return 0
            val r = n.roundedAway()
            return if (r >= MOST) MOST else r.toInt()
        }

        /** JSON text as a value; Null for text that is not JSON. */
        fun parse(text: String): Json = try {
            val body = text.removePrefix("﻿")
            val start = body.indexOfFirst { !it.isWhitespace() }
            if (start < 0) {
                Null
            } else {
                val tokener = JSONTokener(body)
                val value = tokener.nextValue()
                when {
                    // anything after the value: not one JSON text
                    tokener.nextClean() != 0.toChar() -> Null
                    // org.json reads a bare word as a string; JSON has none
                    value is String && body[start] != '"' -> Null
                    else -> from(value)
                }
            }
        } catch (e: Exception) {
            Null
        } catch (e: StackOverflowError) {
            Null
        }

        /** JSON bytes (UTF-8) as a value; Null for bytes that are not JSON. */
        fun parse(bytes: ByteArray): Json = parse(String(bytes, Charsets.UTF_8))

        /**
         * A value from what org.json reads (JSONObject, JSONArray, JSONObject.NULL) or from Kotlin's own (Map, List,
         * String, Number, Boolean, null, Json). Anything else is Null.
         */
        fun from(any: Any?): Json = when {
            any == null || any == JSONObject.NULL -> Null
            any is Json -> any
            any is Boolean -> Bool(any)
            any is Number -> Num(any.toDouble())
            any is CharSequence -> Str(any.toString())
            any is JSONArray -> Arr((0 until any.length()).map { from(any.opt(it)) })
            any is JSONObject -> {
                val m = LinkedHashMap<String, Json>()
                for (k in any.keys()) m[k] = from(any.opt(k))
                Obj(m)
            }
            any is Map<*, *> -> Obj(any.entries.associate { (k, v) -> k.toString() to from(v) })
            any is Iterable<*> -> Arr(any.map { from(it) })
            any is Array<*> -> Arr(any.map { from(it) })
            else -> Null
        }

        /** An object from pairs: `Json.obj("id" to "p1", "range" to "7d")`. */
        fun obj(vararg pairs: Pair<String, Any?>): Json = Obj(pairs.associate { it.first to from(it.second) })

        /** An array from values: `Json.arr(1, "two", Json.Null)`. */
        fun arr(vararg values: Any?): Json = Arr(values.map { from(it) })

        private fun quote(s: String, out: StringBuilder) {
            out.append('"')
            for (c in s) {
                when (c) {
                    '"' -> out.append("\\\"")
                    '\\' -> out.append("\\\\")
                    '\n' -> out.append("\\n")
                    '\r' -> out.append("\\r")
                    '\t' -> out.append("\\t")
                    '\b' -> out.append("\\b")
                    '\u000C' -> out.append("\\f")
                    ' ', ' ' -> out.append(String.format(Locale.ROOT, "\\u%04x", c.code))
                    else -> if (c < ' ') out.append(String.format(Locale.ROOT, "\\u%04x", c.code)) else out.append(c)
                }
            }
            out.append('"')
        }
    }
}

/** Swift's Double.rounded(): to the nearest whole number, a half away from zero. */
internal fun Double.roundedAway(): Double {
    if (!isFinite()) return this
    val whole = truncate(this)
    return if (abs(this - whole) >= 0.5) whole + sign(this) else whole
}

/**
 * The first `max` characters of `s`, a character being what a person sees as one (an emoji with its modifiers, a
 * letter with its accents), as Swift's `prefix` counts them. Never splits a character.
 */
internal fun prefix(s: String, max: Int): String {
    if (max <= 0) return ""
    if (s.length <= max) return s
    val it = BreakIterator.getCharacterInstance(Locale.ROOT)
    it.setText(s)
    var end = 0
    var n = 0
    while (n < max) {
        val next = it.next()
        if (next == BreakIterator.DONE) return s
        end = next
        n++
    }
    return s.substring(0, end)
}

object Dates {
    /**
     * "2026-12-05T02:00:02.494Z", "2026-12-05T02:00:02Z", an hour bucket "2026-12-05T02" (a UTC hour, an instant the
     * phone shows in its own time, as the dashboard does) or a day "2026-12-05" (see `day`).
     */
    fun parse(s: String, zone: ZoneId = ZoneId.systemDefault()): Instant? {
        iso(s)?.let { return it }
        if (s.length == 13) iso("$s:00:00Z")?.let { return it }
        if (s.length == 10) return day(s, zone)
        return null
    }

    private fun iso(s: String): Instant? = try {
        OffsetDateTime.parse(s, DateTimeFormatter.ISO_OFFSET_DATE_TIME).toInstant()
    } catch (e: Exception) {
        null
    }

    /**
     * A day key ("2026-12-03", the collector's UTC day, dashboard.ts dayKey) as the start of that same calendar day in
     * the phone's time zone. The dashboard labels a day bucket with its own date whatever the reader's zone (pages.ts
     * label: timeZone "UTC"); UTC midnight would fall on the evening before west of UTC, and a chart binned by the
     * phone's calendar would draw and label every day one day early.
     */
    fun day(s: String, zone: ZoneId = ZoneId.systemDefault()): Instant? {
        val parts = s.split("-")
        if (s.length != 10 || parts.size != 3 || parts[0].length != 4 || parts[1].length != 2 || parts[2].length != 2) return null
        val y = parts[0].toIntOrNull() ?: return null
        val m = parts[1].toIntOrNull() ?: return null
        val d = parts[2].toIntOrNull() ?: return null
        if (m !in 1..12 || d !in 1..31) return null
        // a day the calendar does not have (2026-02-31) is refused, not moved
        return try {
            LocalDate.of(y, m, d).atStartOfDay(zone).toInstant()
        } catch (e: Exception) {
            null
        }
    }
}
