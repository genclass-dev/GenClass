// How an app is doing, in degrees: the dashboard's own status line (telemetry-worker/src/pages.ts verdict), so the
// phone and the website never disagree about the same numbers. The port of apps/ios/GenClass/Core/Verdict.swift.
//
//   Waiting          the app has never sent anything (no last event): no status at all, as the dashboard draws none
//                    until the first event (pages.ts render: "Waiting for the first event")
//   Nothing arrived  no page load in the period, from an app that had some before
//   Healthy          nothing in the period
//   Minor issues     every problem fixed live; or problems not fixed live on under 1 in 200 page loads; or measured
//                    checks on under 1 in 10; or cosmetic checks only, however many; or nothing counted and problems
//                    in recordings, or rage clicks
//   Needs attention  problems on 1 in 200 to 1 in 50; errors; checks that are not cosmetic on 1 in 10 or more
//   Serious          problems on 1 in 50 to 1 in 10
//   Critical         problems on 1 in 10 page loads or more
//
// Invariants:
// - Pure: the same numbers give the same words. Without page loads to compare, the count alone decides: 10, 100, 1,000.
// - A change to the rule is made in pages.ts first and copied to Verdict.swift and here (VerdictTests holds the cases).
// - The status words are only Healthy, Minor issues, Needs attention, Serious and Critical. A waiting app has none of
//   them: `waiting` is true, its title says what it waits for, and a screen draws it in the theme's quiet ink, never in
//   a status colour (its `level` is `Minor` only so that a screen that does not look at `waiting` still draws it in
//   plain ink, never in Healthy's green).

package dev.genclass.app.core

data class Verdict(
    val level: Level,
    val title: String,
    val detail: String,
    /** the app has never sent anything: no status word, no status colour (see the header) */
    val waiting: Boolean = false,
) {
    /** Ordered as Swift's: Ok < Minor < Warn < Bad (an enum compares by its order). */
    enum class Level { Ok, Minor, Warn, Bad }

    companion object {
        /** An app that has sent nothing yet. */
        val waitingForFirstLoad = Verdict(Level.Minor, "Waiting for the first page load", "Its numbers show here once the app sends its first page load.", waiting = true)

        /** `Verdict(stats)`, as Swift's `Verdict(_ s: AppStats)`. */
        operator fun invoke(s: AppStats): Verdict = of(s)

        fun of(s: AppStats): Verdict {
            if (s.waiting) return waitingForFirstLoad
            val loads = s.pageLoads
            val errs = s.errors
            // a fix still in place counts as fixed live, for the model's problems and the checks' alike
            val bugs = maxOf(0, s.found - s.fixedLive)
            val chk = maxOf(0, s.checks - s.checksFixed)

            fun share(x: Int): String {
                // a page load can meet several, so a count above the loads is no share of them
                if (loads <= 0 || x > loads) return ""
                val p = 100 * x.toDouble() / loads.toDouble()
                return ", on " + (if (p < 1) "under 1%" else "${p.roundedAway().toInt()}%") + " of page loads"
            }

            return if (s.problems == 0 && errs == 0 && s.recorded > 0) {
                // in no total, and there to fix
                Verdict(Level.Minor, "Minor issues", Format.plural(s.recorded, "problem", "problems") + " in recordings")
            } else if (s.nothingArrived) {
                // a site that sends nothing is not known to be well
                Verdict(Level.Minor, "Nothing arrived", s.range.inWords.replaceFirstChar { it.uppercase() })
            } else if (s.problems == 0 && errs == 0) {
                if (s.rageClicks > 0) {
                    Verdict(Level.Minor, "Minor issues", Format.plural(s.rageClicks, "rage click", "rage clicks") + " " + s.range.inWords)
                } else {
                    Verdict(Level.Ok, "Healthy", "No problems " + s.range.inWords)
                }
            } else if (bugs > 0) {
                val rate = if (loads > 0) bugs.toDouble() / loads.toDouble() else if (bugs >= 1000) 0.1 else if (bugs >= 100) 0.02 else if (bugs >= 10) 0.005 else 0.0
                val sub = Format.plural(bugs, "problem", "problems") + " not fixed live" + share(bugs)
                when {
                    rate >= 0.1 -> Verdict(Level.Bad, "Critical", sub)
                    rate >= 0.02 -> Verdict(Level.Bad, "Serious", sub)
                    rate >= 0.005 || errs > 0 -> Verdict(Level.Warn, "Needs attention", sub)
                    else -> Verdict(Level.Minor, "Minor issues", sub)
                }
            } else if (errs > 0) {
                Verdict(Level.Warn, "Needs attention", Format.plural(errs, "error", "errors") + " " + s.range.inWords)
            } else if (chk > 0) {
                val felt = minOf(s.checksFelt, chk)
                val sub = if (felt > 0) Format.plural(chk, "measured check", "measured checks") + " not fixed live" + share(chk) else Format.plural(chk, "cosmetic issue", "cosmetic issues") + share(chk)
                val often = if (loads > 0) felt.toDouble() / loads.toDouble() >= 0.1 else felt >= 100
                Verdict(if (often) Level.Warn else Level.Minor, if (often) "Needs attention" else "Minor issues", sub)
            } else {
                Verdict(Level.Minor, "Minor issues", "All fixed live, not yet in the code")
            }
        }
    }
}
