// What genclass.dev answers, as the app reads it. Each type is built from the server's JSON the way the genclass
// command builds its own (packages/cli/src/api.mjs), so a field the server leaves out is empty here, never an error.
// The port of apps/ios/GenClass/Core/Models.swift: same fields, same cuts, same numbers.
//
// Invariants:
// - Plain immutable values. Text from the server is data: it is cut to a length and shown, never run or parsed further.
// - Keys are the server's own (telemetry-worker/src/dashboard.ts stats, src/watch.ts, src/cli.ts).
// - A number made from the answer (a problem kind's count, pages per visit, the line under Fixed live, what arrived
//   without a page) is made the way the dashboard page makes it (telemetry-worker/src/pages.ts, named at each one),
//   so the phone and the website never show two numbers for the same thing. Nothing is added up across apps.
// - A type Swift builds with a failable init (`init?(json:)`) is built here with `Type.from(json)`, which gives null
//   where Swift gives nil; the others have a constructor `Type(json, api)`.
// - A sort that keeps the server's order between equal counts is a stable sort (Kotlin's sortedWith is one), as the
//   Swift sorts on (count, position).

package dev.genclass.app.core

import java.net.URI
import java.time.Instant
import java.util.Locale

data class Account(val id: String, val email: String?, val githubLogin: String?) {
    constructor(json: Json) : this(json["id"].string ?: "", json["email"].text(200), json["github_login"].text(60))

    /** How the account is named on screen: its email, else its GitHub login. */
    val label: String get() = email ?: githubLogin?.let { "@$it" } ?: "GenClass account"

    /** The account in the server's own keys, so `Account(json)` reads it back (the stored credentials). */
    fun toJson(): Json = Json.obj("id" to id, "email" to email, "github_login" to githubLogin)

    /** Never the email or the login, so a log line that prints an account says nothing about the person. */
    override fun toString(): String = "Account(id=$id)"
}

data class Plan(
    val id: String,
    val name: String,
    /** "paid", "comp" (GenClass's grant), "open", or null for Free */
    val source: String?,
    /** the account works under its team's plan, not one of its own (the overview's `via: "team"`, cli.ts workingAccess) */
    val viaTeam: Boolean,
) {
    companion object {
        fun from(json: Json): Plan? {
            val id = json["id"].text(40) ?: return null
            return Plan(id, json["name"].text(40) ?: id, json["source"].text(20), json["via"].string == "team")
        }
    }
}

data class Project(
    val id: String,
    val name: String,
    val dashboardURL: URI? = null,
    val created: Instant? = null,
    val lastEvent: Instant? = null,
    /** an app of a team this account is a member of: it can be read, its owner changes it */
    val shared: Boolean = false,
    val plan: Plan? = null,
    val needsPlan: Boolean = false,
) {
    companion object {
        fun from(json: Json, api: ApiClient): Project? {
            val id = json["id"].string
            if (id.isNullOrEmpty()) return null
            return Project(
                id = id,
                name = json["name"].text(80) ?: "unnamed",
                dashboardURL = api.link(json["dashboard_url"]),
                created = json["created"].date,
                lastEvent = json["last_event"].date,
                shared = json["shared"].flag,
                plan = Plan.from(json["plan"]),
                needsPlan = json["needs_plan"].flag,
            )
        }
    }
}

data class Overview(
    val account: Account,
    val plan: Plan?,
    val projects: List<Project>,
    val billingURL: URI?,
    /** whether this server has a model for questions */
    val hasModel: Boolean,
) {
    constructor(json: Json, api: ApiClient) : this(
        account = Account(json["account"]),
        plan = Plan.from(json["plan"]),
        projects = json["projects"].items.mapNotNull { Project.from(it, api) },
        billingURL = api.link(json["billing_url"]),
        hasModel = json["suggestions"]["model"].flag,
    )

    constructor(account: Account, projects: List<Project>) : this(account, null, projects, null, false)
}

enum class StatsRange(val raw: String) {
    Day("24h"),
    Week("7d"),
    Month("30d");

    val id: String get() = raw
    val short: String get() = if (this == Day) "24h" else if (this == Week) "7 days" else "30 days"

    /** the dashboard's own words (telemetry-worker/src/pages.ts RANGE), lower-cased for the middle of a line */
    val inWords: String get() = if (this == Day) "in the last 24 hours" else if (this == Week) "in the last 7 days" else "in the last 30 days"
    val before: String get() = if (this == Day) "the 24 hours before" else if (this == Week) "the previous 7 days" else "the previous 30 days"

    companion object {
        fun fromRaw(raw: String?): StatsRange? = entries.firstOrNull { it.raw == raw }
    }
}

data class KeyCount(val key: String, val count: Int) {
    val id: String get() = key

    companion object {
        fun list(json: Json, max: Int = 200): List<KeyCount> = json.items.take(max).mapNotNull { x ->
            val k = x["key"].string ?: return@mapNotNull null
            KeyCount(prefix(k, 300), x["count"].count)
        }
    }
}

/** A problem on a page: the server's key is "kind TAB page". The rows of an app's Problems part. */
data class Issue(val kind: String, val route: String, val count: Int, val source: Source) {
    enum class Source(val raw: String) { Found("found"), Possible("possible"), Check("check") }

    val id: String get() = "${source.raw}|$kind|$route"

    companion object {
        fun list(pairs: List<KeyCount>, source: Source): List<Issue> = pairs.mapNotNull { p ->
            val parts = p.key.split("\t", limit = 2)
            val kind = parts.first()
            if (kind.isEmpty()) return@mapNotNull null
            Issue(kind, if (parts.size > 1) parts[1] else "", p.count, source)
        }
    }
}

/**
 * One kind of problem in the period, all its pages together: a card of the dashboard's "To fix" and Problems
 * (pages.ts problemList). Its count is the kind's whole count in the period, from the server's per-kind list
 * (detect_diagnosis, check_kind), so it includes the times that came without a page.
 */
data class IssueKind(
    val kind: String,
    /** `Found` (the model's) or `Check` (a measured check) */
    val source: Issue.Source,
    val count: Int,
    /** the pages it happened on, the most first (pages.ts whereFor); may be empty when none came with a page */
    val pages: List<Issue>,
) {
    val id: String get() = "${source.raw}|$kind"
    val impact: Impact get() = Kinds.impact(kind)

    /** The kind as one Issue for the problem sheet: its whole count, on its page when it had only one, else "". */
    val issue: Issue get() = Issue(kind, if (pages.size == 1) pages[0].route else "", count, source)
}

/**
 * Past the plan's problems a month (Free: 5,000; dashboard.ts holdProblems, `locked.limit`): the lists stop at the day
 * that took it past, and the `held` problems found since are in the totals and charts only. The dashboard's banner
 * says so (pages.ts limitLock); an empty list then never reads as "no problems".
 */
data class ProblemsLimit(
    val limit: Int,
    val used: Int,
    val held: Int,
    /** the day the lists stop (a UTC day, as that calendar day on the phone) */
    val from: Instant?,
    val plan: String?,
    val price: String?,
    val trialDays: Int?,
    val upgradeURL: URI?,
) {
    companion object {
        fun from(json: Json, api: ApiClient): ProblemsLimit? {
            if (json !is Json.Obj || json["limit"].number == null) return null
            val days = json["trial_days"].count
            return ProblemsLimit(
                limit = json["limit"].count,
                used = json["used"].count,
                held = json["held"].count,
                from = json["from"].date,
                plan = json["plan"].text(40),
                price = json["price"].text(60),
                trialDays = if (days > 0) days else null,
                upgradeURL = api.link(json["upgrade_url"]),
            )
        }
    }
}

data class SeriesPoint(
    val bucket: String,
    /**
     * Where the bucket goes on a chart binned by the phone's calendar: an hour bucket is its UTC hour (shown in the
     * phone's time, as the dashboard does); a day bucket is the start of that same calendar day in the phone's time
     * zone (Dates.day), so "2026-12-03" charts and reads as Dec 3 everywhere, as on the dashboard.
     */
    val date: Instant?,
    val pageLoads: Int,
    val found: Int,
    val handled: Int,
    val possible: Int,
    val checks: Int,
    val views: Int,
    val visits: Int,
    /** problems of each kind in this bucket */
    val kinds: Map<String, Int> = emptyMap(),
) {
    val id: String get() = bucket
}

data class RecentEvent(
    val index: Int,
    val at: Instant?,
    val route: String,
    val kind: String,
    val confidence: Double?,
    val tier: String,
    val executed: Boolean,
    val ran: String?,
) {
    val id: Int get() = index

    /** Whether GenClass itself did something on the page (the dashboard's own rule, packages/cli/src/kinds.mjs didAct). */
    val acted: Boolean
        get() {
            if (tier != "acted" || !executed || ran.isNullOrEmpty()) return false
            return ran !in listOf("deliver", "send", "apply")
        }
}

data class Funnel(val name: String, val steps: List<String>, val counts: List<Int>) {
    val id: String get() = name + steps.joinToString(">")
}

data class AgentWork(
    val found: Int = 0,
    val reproduced: Int = 0,
    val fixed: Int = 0,
    val closed: Int = 0,
    val open: Int = 0,
    val last: Instant? = null,
) {
    /** Any of them above zero (Swift adds them up; in Long here, so five counts at their cap never wrap below zero). */
    val any: Boolean get() = found.toLong() + reproduced + fixed + closed + open > 0
}

/** A part the app's plan leaves out, in the server's words. */
data class PlanLock(val plan: String?, val price: String?, val trialDays: Int?, val upgradeURL: URI?) {
    companion object {
        fun from(json: Json, api: ApiClient): PlanLock? {
            if (json !is Json.Obj) return null
            val days = json["trial_days"].count
            return PlanLock(json["plan"].text(40), json["price"].text(60), if (days > 0) days else null, api.link(json["upgrade_url"]))
        }
    }
}

/** The stable sort the dashboard uses: the most first, the server's order between equal counts. */
private fun <T> mostFirst(list: List<T>, count: (T) -> Int): List<T> = list.sortedWith(compareByDescending(count))

data class AppStats(
    val name: String,
    val range: StatsRange,
    val lastEvent: Instant?,
    val generated: Instant?,
    val totals: Map<String, Double>,
    val previous: Map<String, Double>,
    val breakdowns: Map<String, List<KeyCount>>,
    val series: List<SeriesPoint>,
    val recent: List<RecentEvent>,
    val funnels: List<Funnel>,
    val agent: AgentWork,
    val visitsEntry: List<KeyCount>,
    val visitsExit: List<KeyCount>,
    /** visits of one page (the visits table, `visits.bounces`) */
    val bounces: Int,
    /** visits in the period from the visits table (`visits.sessions`): what pages per visit and one-page visits divide by */
    val visitSessions: Int,
    /** the pages those visits opened (`visits.pages`) */
    val visitPages: Int,
    val analyticsLock: PlanLock?,
    val problemsLock: PlanLock?,
    /**
     * The plan leaves out how to fix each problem (`locked.prompts`, cli.ts lockPrompts): the problems are all here,
     * and the dashboard shows no "Fix:" line and no fix prompt (pages.ts FIXLOCK), so neither does the phone.
     */
    val promptsLock: PlanLock?,
    /** past the plan's problems a month: the lists stop at a day, the totals go on (`locked.limit`) */
    val problemsLimit: ProblemsLimit?,
    val dashboardURL: URI?,
    /** the server's sample app: simulated numbers, never a real site's */
    val demo: Boolean,
    /**
     * How many problems only the app's recordings show (JavaScript errors, clicks that do nothing), and whether rage
     * clicks are among them (cli.ts recordedCount): in no total and no list here, the dashboard has them.
     */
    val recorded: Int,
    val recordedRage: Boolean,
    /** its page loads stopped before the period began (dashboard.ts silent): not known to be well */
    val silent: Boolean,
    /** the answer these numbers were read from, without the app's key: what the disk copy keeps (Store.persist) */
    val source: Json,
) {
    companion object {
        /** An app's numbers from the server's answer (GET /api/cli/app, /api/projects/sample). */
        operator fun invoke(j: Json, api: ApiClient): AppStats {
            val kinds = HashMap<String, Map<String, Int>>()
            for (t in j["typeSeries"].items) {
                val bucket = t["bucket"].string ?: continue
                kinds[bucket] = t["counts"].fields.mapValues { it.value.count }
            }
            val st = j["agent"]["stages"]
            return AppStats(
                name = j["name"].text(80) ?: "",
                range = StatsRange.fromRaw(j["range"].string) ?: StatsRange.Week,
                lastEvent = j["lastEvent"].date,
                generated = j["generated"].date,
                totals = numbers(j["totals"]),
                previous = numbers(j["previous"]),
                breakdowns = j["breakdowns"].fields.mapValues { KeyCount.list(it.value) },
                series = j["series"].items.takeLast(400).mapNotNull { x ->
                    val bucket = x["bucket"].text(24) ?: return@mapNotNull null
                    SeriesPoint(
                        bucket = bucket, date = Dates.parse(bucket), pageLoads = x["sessions"].count, found = x["detections"].count,
                        handled = x["acted"].count, possible = x["possible"].count, checks = x["checks"].count,
                        views = x["ix_views"].count, visits = x["ix_sessions"].count, kinds = kinds[bucket] ?: emptyMap(),
                    )
                },
                recent = j["recent"].items.take(50).mapIndexed { i, x ->
                    RecentEvent(
                        index = i, at = x["t"].date, route = x["route"].text(200) ?: "", kind = x["diagnosis"].text(60) ?: "",
                        confidence = x["confidence"].number, tier = x["kind"].text(20) ?: "",
                        executed = x["executed"].flag || x["executed"].count == 1, ran = x["ran"].text(60),
                    )
                },
                funnels = j["funnels"].items.take(5).mapNotNull { f ->
                    val steps = f["steps"].items.mapNotNull { it.text(120) }
                    if (steps.isEmpty()) return@mapNotNull null
                    Funnel(f["name"].text(60) ?: "Funnel", steps.take(6), f["counts"].items.take(6).map { it.count })
                },
                agent = AgentWork(st["found"].count, st["reproduced"].count, st["fixed"].count, st["closed"].count, st["open"].count, j["agent"]["last"].date),
                visitsEntry = KeyCount.list(j["visits"]["entry"], max = 25),
                visitsExit = KeyCount.list(j["visits"]["exit"], max = 25),
                bounces = j["visits"]["bounces"].count,
                visitSessions = j["visits"]["sessions"].count,
                visitPages = j["visits"]["pages"].count,
                analyticsLock = PlanLock.from(j["locked"]["analytics"], api),
                problemsLock = PlanLock.from(j["locked"]["problems"], api),
                promptsLock = PlanLock.from(j["locked"]["prompts"], api),
                problemsLimit = ProblemsLimit.from(j["locked"]["limit"], api),
                dashboardURL = api.link(j["dashboard_url"]),
                demo = j["demo"].flag || (j["token"].string ?: "").startsWith("gc_SAMPLE"),
                recorded = j["recorded"].count,
                recordedRage = j["recorded_rage"].flag,
                silent = j["silent"].flag,
                source = j.without("token"),
            )
        }

        private fun numbers(j: Json): Map<String, Double> {
            val out = LinkedHashMap<String, Double>()
            for ((k, v) in j.fields) v.number?.let { out[k] = it }
            return out
        }
    }

    fun total(key: String): Int = Json.whole(totals[key] ?: 0.0)
    fun before(key: String): Int? = previous[key]?.let { Json.whole(it) }
    fun list(key: String): List<KeyCount> = breakdowns[key] ?: emptyList()

    /** A breakdown as counts by key, a key sent twice added up (pages.ts map), the sum held at Json.MOST like a count. */
    fun counts(key: String): Map<String, Int> {
        val out = LinkedHashMap<String, Int>()
        for (k in list(key)) out[k.key] = minOf(Json.MOST.toLong(), (out[k.key] ?: 0).toLong() + k.count).toInt()
        return out
    }

    val pageLoads: Int get() = total("sessions")

    /** problems GenClass's model found */
    val found: Int get() = total("detections")

    /** of those, the ones it fixed on the visitor's screen */
    val fixedLive: Int get() = total("interventions")
    val possible: Int get() = total("possible")

    /** measured checks (layout, images, text) that failed */
    val checks: Int get() = total("checks")
    val errors: Int get() = total("errors")

    /** every problem of the period, the model's and the measured checks' (pages.ts problemsOf): from the totals, never the lists */
    val problems: Int get() = found + checks
    val pageViews: Int get() = total("ix_views")

    /** rage clicks when there are enough to be one thing to fix and the recordings do not list them already, else 0 (pages.ts rageOf) */
    val rageClicks: Int get() = total("ix_rage").let { if (it >= Kinds.rageFew && !recordedRage) it else 0 }

    /** nothing arrived in the period from an app that sent page loads before (pages.ts nothingCame) */
    val nothingArrived: Boolean get() = silent && recorded == 0

    /** measured checks that do more than look wrong, by the per-kind list (pages.ts verdictOf), held at Json.MOST like a count */
    val checksFelt: Int
        get() = minOf(Json.MOST.toLong(), list("check_kind").filter { Kinds.impact(it.key) != Impact.Cosmetic }.sumOf { it.count.toLong() }).toInt()

    /**
     * The app has never sent anything: no last event and nothing counted (the dashboard shows "Waiting for the first
     * event" and no status, pages.ts render). Verdict says "Waiting for the first page load" for it.
     */
    val waiting: Boolean get() = lastEvent == null && pageLoads == 0 && problems == 0 && errors == 0

    // ------------------------------------------------------------------------------------------------- fixed live

    /** Check fixes still in place when their page loads ended (the dashboard's checkFixed). */
    val checksFixed: Int
        get() {
            val o = counts("check_fix")
            return minOf(checks, maxOf(0, (o["applied"] ?: 0) - (o["undone"] ?: 0)))
        }

    /** Check fixes applied in the period, undone later or not (`check_fix` applied): a line of "What GenClass did". */
    val checkFixesApplied: Int get() = counts("check_fix")["applied"] ?: 0

    /**
     * The "Fixed live" number: the model's applied actions and the check fixes still in place (pages.ts tiles,
     * "Stopped by GenClass"); for the sample, the actions alone, as its dashboard shows it.
     */
    val fixedLiveTotal: Int get() = if (demo) fixedLive else fixedLive + checksFixed

    /** GenClass ran in guard or heal mode in the period, so it could act (pages.ts: modes guard + heal > 0). */
    val acting: Boolean
        get() {
            val m = counts("mode")
            return (m["guard"] ?: 0) + (m["heal"] ?: 0) > 0
        }

    /**
     * The line under "Fixed live", the dashboard's own (pages.ts tiles): "Observe mode" when no page load ran in guard
     * or heal mode; else the share of applied actions undone later ("10% undone"); null when there is nothing to say
     * (nothing applied, or the sample).
     */
    val fixedLiveNote: String?
        get() {
            if (demo) return null
            if (!acting) return "Observe mode"
            val o = counts("action_outcome")
            // applied = outcomes.applied || T0.interventions || 0
            val applied = if ((o["applied"] ?: 0) > 0) o["applied"]!! else fixedLive
            if (applied <= 0) return null
            return "${(100 * (o["undone"] ?: 0).toDouble() / applied.toDouble()).roundedAway().toLong()}% undone"
        }

    /**
     * What GenClass did on the page, the most first: the model's actions and, as one more line, the measured checks'
     * fixes (key "check_fix", Kinds.action names it), as pages.ts acted() lists them.
     */
    val didOnPage: List<KeyCount>
        get() {
            val did = list("intervention")
            val fixes = checkFixesApplied
            if (fixes <= 0) return did
            return mostFirst(did + KeyCount("check_fix", fixes)) { it.count }
        }

    // --------------------------------------------------------------------------------------------------- problems

    /**
     * Every kind of problem in the period, the model's (without "expected") and the measured checks', each with its
     * pages, in the command's order (packages/cli/src/kinds.mjs problemList): what stops visitors, what slows them,
     * what only looks wrong; in each, what is urgent and then the most frequent first. Its first ones are the
     * overview's "To fix"; its length is the number of kinds the dashboard counts.
     */
    val issueKinds: List<IssueKind>
        get() {
            val byKind = Issue.list(list("detect_issue").filter { it.key.contains("\t") }, Issue.Source.Found).groupBy { it.kind }
            val checksByKind = Issue.list(list("check_issue").filter { it.key.contains("\t") }, Issue.Source.Check).groupBy { it.kind }
            val out = ArrayList<IssueKind>()
            for (k in list("detect_diagnosis")) {
                if (k.key == "expected") continue
                var pages = mostFirst(byKind[k.key] ?: emptyList()) { it.count }
                if (pages.isEmpty()) {
                    // the latest detections' pages, when the per-page list has none for this kind (pages.ts whereOf)
                    val seen = LinkedHashMap<String, Int>()
                    for (r in recent) {
                        if (r.tier == "detect" && r.kind == k.key && r.route.isNotEmpty()) seen[r.route] = (seen[r.route] ?: 0) + 1
                    }
                    pages = mostFirst(seen.map { (route, n) -> Issue(k.key, route, n, Issue.Source.Found) }) { it.count }
                }
                out.add(IssueKind(k.key, Issue.Source.Found, k.count, pages))
            }
            for (k in list("check_kind")) {
                if (k.count <= 0) continue
                out.add(IssueKind(k.key, Issue.Source.Check, k.count, mostFirst(checksByKind[k.key] ?: emptyList()) { it.count }))
            }
            // a stable sort, as the page's: between kinds of the same place, the model's first, in the server's order
            return out.sortedWith(compareBy<IssueKind> { it.impact }.thenBy { !Kinds.urgent(it) }.thenByDescending { it.count })
        }

    /** Every problem on a page, the model's and the measured checks', the most frequent first: the Problems part's rows. */
    val issues: List<Issue>
        get() = (Issue.list(list("detect_issue"), Issue.Source.Found) + Issue.list(list("check_issue"), Issue.Source.Check))
            .filter { it.kind != "expected" }
            .sortedWith(compareByDescending<Issue> { it.count }.thenBy { it.id })

    val possibleIssues: List<Issue>
        get() = Issue.list(list("possible_issue"), Issue.Source.Possible).sortedWith(compareByDescending<Issue> { it.count }.thenBy { it.id })

    /** The part of a total that came without a page, when the server says how many came with one (dashboard.ts *WithPage). */
    private fun withoutPage(all: Int, withPage: String): Int {
        val w = totals[withPage] ?: return 0
        return maxOf(0, all - Json.whole(w))
    }

    /** problems the model found that came without a page: in the totals, on no page's row */
    val foundWithoutPage: Int get() = withoutPage(found, "detectionsWithPage")

    /** measured checks that came without a page */
    val checksWithoutPage: Int get() = withoutPage(checks, "checksWithPage")

    /** possible issues that came without a page */
    val possibleWithoutPage: Int get() = withoutPage(possible, "possibleWithPage")

    /**
     * The dashboard's line under the pages (pages.ts pages()): "3 problems arrived without a page. 2 measured checks
     * arrived without a page.", or null when every one came with its page. Possible issues are named only when the
     * period has some on a page, as there.
     */
    val withoutPageNote: String?
        get() {
            val notes = ArrayList<String>()
            if (foundWithoutPage > 0) notes.add(Format.plural(foundWithoutPage, "problem", "problems") + " arrived without a page.")
            if (possibleIssues.isNotEmpty() && possibleWithoutPage > 0) notes.add(Format.plural(possibleWithoutPage, "possible issue", "possible issues") + " arrived without a page.")
            if (checksWithoutPage > 0) notes.add(Format.plural(checksWithoutPage, "measured check", "measured checks") + " arrived without a page.")
            return if (notes.isEmpty()) null else notes.joinToString(" ")
        }

    // ----------------------------------------------------------------------------------------------------- visits

    /**
     * Visits in the period: the visits table's count, else the page-view visits (pages.ts visits(): V.sessions ||
     * T0.ix_sessions). Zero with page views means the app's runtime sends no visits (`visitsNeedNewestRuntime`).
     */
    val visits: Int get() = if (visitSessions > 0) visitSessions else total("ix_sessions")

    /** Visitor analytics are on and something came (pages.ts visits(): page views, or a click). */
    val analyticsOn: Boolean get() = analyticsLock == null && (pageViews > 0 || list("ix_click").isNotEmpty())

    /** Page views came but no visits: the dashboard says "Visits need the newest @genclass/runtime" instead of zeros. */
    val visitsNeedNewestRuntime: Boolean get() = analyticsOn && visits == 0

    /** "2.6", "3": pages per visit, one decimal, from the visits table (pages.ts: round(10 * V.pages / V.sessions) / 10); null without visits. */
    val pagesPerVisit: String?
        get() {
            if (visitSessions <= 0) return null
            val v = (10 * visitPages.toDouble() / visitSessions.toDouble()).roundedAway() / 10
            return if (v == v.roundedAway()) v.toInt().toString() else Format.fixed(v, 1)
        }

    /** "41%": visits that left after one page (pages.ts: share(V.bounces, V.sessions)); null without visits. */
    val onePageVisits: String? get() = if (visitSessions > 0) Format.percent(bounces, visitSessions) else null
}

// --------------------------------------------------------------------------------------------------- the account

/**
 * The plan of a paying team the account has a seat in, as GET /api/cli/account sends it (`team_plan`, cli.ts
 * teamPlanJson) and the genclass command reads it (packages/cli/src/api.mjs teamPlanOf). The seat is one the team's
 * owner pays for, so the member never reads as Free.
 */
data class TeamPlan(
    val id: String,
    val name: String,
    /** "paid", "comp" (GenClass's grant for the team) or "open"; null when the server says none of them */
    val source: String?,
    /** whose team: the owner's email or "@login"; null when the server does not say */
    val owner: String?,
    /** the apps the plan covers for the team; null: no limit */
    val apps: Int?,
    /** the apps the team has; null when the server does not say */
    val usedApps: Int?,
    val historyDays: Int?,
) {
    companion object {
        fun from(t: Json): TeamPlan? {
            if (t !is Json.Obj) return null
            val id = t["id"].text(40) ?: return null
            return TeamPlan(
                id = id,
                name = t["name"].text(40) ?: id,
                source = t["source"].string?.takeIf { it in listOf("paid", "comp", "open") },
                owner = t["owner"].text(120),
                apps = t["apps"].countOrNil,
                // only a whole number that is not negative, as the command reads it
                usedApps = t["used_apps"].number?.takeIf { it >= 0 && it == it.roundedAway() }?.let { Json.whole(it) },
                historyDays = t["history_days"].countOrNil,
            )
        }
    }

    /** "On ana@example.com's team", or "On your team" when the server names no owner (manage.mjs). */
    val teamLine: String get() = owner?.let { "On $it's team" } ?: "On your team"

    /** "2 of 3", "2, no limit": the team's apps as the command writes them (manage.mjs "Team apps"). */
    val appsLine: String
        get() {
            val apps = apps ?: return usedApps?.let { "${Format.number(it)}, no limit" } ?: "No limit"
            return usedApps?.let { "${Format.number(it)} of ${Format.number(apps)}" } ?: Format.number(apps)
        }
}

data class AccountDetail(
    /** the account's own plan's id (`plan.id`); null from a server that sends none */
    val planID: String?,
    /** the account's own plan: what it pays for, Free when it pays for nothing (see `workingTeamPlan`) */
    val planName: String,
    val planPrice: String?,
    val planSummary: String?,
    val access: String?,
    val appsLimit: Int?,
    val appsUsed: Int,
    val historyDays: Int?,
    val seats: Int?,
    val seatsUsed: Int,
    val subscriptionStatus: String?,
    val periodEnd: Instant?,
    val cancels: Boolean,
    val members: List<String>,
    val billingURL: URI?,
    /** the plan of a paying team the account has a seat in, when the server sends one (`team_plan`) */
    val teamPlan: TeamPlan?,
) {
    constructor(j: Json, api: ApiClient) : this(
        planID = j["plan"]["id"].text(40),
        planName = j["plan"]["name"].text(40) ?: "Free",
        planPrice = j["plan"]["price"].text(60),
        planSummary = j["plan"]["summary"].text(200),
        access = j["access"].text(20),
        appsLimit = j["limits"]["apps"].countOrNil,
        appsUsed = j["used"]["apps"].count,
        historyDays = j["limits"]["history_days"].countOrNil,
        seats = j["team"]["seats"].countOrNil,
        seatsUsed = j["team"]["used"].count,
        subscriptionStatus = j["subscription"]["status"].text(30),
        periodEnd = j["subscription"]["current_period_end"].date,
        cancels = j["subscription"]["cancel_at_period_end"].flag,
        members = j["team"]["members"].items.take(200).map { m ->
            m["email"].text(120) ?: m["github_login"].text(60)?.let { "@$it" } ?: "a GenClass account"
        },
        billingURL = api.link(j["billing_url"]),
        teamPlan = TeamPlan.from(j["team_plan"]),
    )

    /**
     * The plan the account works under when it is its team's and not its own (manage.mjs: team_plan whose id differs
     * from plan.id). When set, the account's plan is this one: its name, "On <owner>'s team", the team's apps and
     * history; the account's own Free, apps and seats are not its plan.
     */
    val workingTeamPlan: TeamPlan?
        get() {
            val t = teamPlan ?: return null
            return if (t.id != planID) t else null
        }

    /** Never the team's addresses, so a log line that prints the account says nothing about the people on it. */
    override fun toString(): String = "AccountDetail(plan=$planName, members=${members.size})"
}

// --------------------------------------------------------------------------------------- visits (Live Watch)

data class VisitProblem(val kind: String, val what: String, val count: Int, val route: String?) {
    val id: String get() = "$kind|$what|${route ?: ""}"

    /** One line: what it was, or its kind when the recording does not say. */
    val line: String
        get() {
            if (what.isNotEmpty()) return what
            return if (kind == "rage") "Rage clicks" else if (kind == "error") "A JavaScript error" else "A GenClass finding"
        }

    companion object {
        fun from(p: Json): VisitProblem? {
            val k = p["kind"].string?.takeIf { it in listOf("error", "finding", "rage") } ?: return null
            return VisitProblem(k, p["what"].text(300) ?: "", p["count"].count, p["route"].text(200))
        }
    }
}

private val REC = Regex("^[0-9a-f]{16}$")
private val COUNTRY = Regex("^[A-Z]{2}$")

data class Visit(
    val rec: String,
    val started: Instant?,
    val lastAt: Instant?,
    val device: String?,
    val country: String?,
    val city: String?,
    val entry: String?,
    val durationMs: Int,
    val pages: Int,
    val clicks: Int,
    val flags: Int,
    val problems: List<VisitProblem>?,
    val ended: Boolean,
) {
    val id: String get() = rec

    /** "Toronto, CA", "Canada", or null when the recording has no place. */
    val place: String?
        get() = when {
            city != null && country != null -> "$city, $country"
            country != null -> Place.name(country)
            city != null -> city
            else -> null
        }

    companion object {
        fun from(r: Json): Visit? {
            val rec = r["rec"].string?.takeIf { REC.matches(it) } ?: return null
            return Visit(
                rec = rec,
                started = r["started"].date,
                lastAt = r["last_at"].date,
                device = r["device"].string?.takeIf { it in listOf("desktop", "mobile", "tablet") },
                country = r["country"].string?.takeIf { COUNTRY.matches(it) },
                city = r["city"].text(64),
                entry = r["entry"].text(200),
                durationMs = r["dur_ms"].count,
                pages = r["pages"].count,
                clicks = r["clicks"].count,
                flags = r["flags"].count,
                problems = if (r["problems"] is Json.Arr) r["problems"].items.take(6).mapNotNull { VisitProblem.from(it) } else null,
                ended = r["ended"].flag || r["ended"].count == 1,
            )
        }
    }
}

data class VisitList(
    val visits: List<Visit>,
    /** the recordings of visitors on the site right now; null when the app's plan has no Live Watch */
    val live: List<String>?,
    val planName: String?,
    val limit: Int?,
    val used: Int,
    val upgradePlan: String?,
    val upgradeURL: URI?,
    val dashboardURL: URI?,
) {
    constructor(j: Json, api: ApiClient) : this(
        visits = j["recordings"].items.take(200).mapNotNull { Visit.from(it) },
        live = if (j["live"] is Json.Arr) j["live"].items.mapNotNull { it.string } else null,
        planName = j["plan"]["name"].text(40),
        limit = j["plan"]["limit"].countOrNil,
        used = j["plan"]["used"].count,
        upgradePlan = j["upgrade"]["plan"].text(40),
        upgradeURL = api.link(j["upgrade"]["url"]),
        dashboardURL = api.link(j["dashboard_url"]),
    )

    val liveVisits: List<Visit>
        get() {
            val on = live?.toSet() ?: return emptyList()
            return visits.filter { it.rec in on }
        }
}

data class StoryPage(
    val index: Int,
    val atMs: Int,
    val stayedMs: Int,
    val route: String,
    val device: String,
    val clicks: Int,
    val rage: Int,
    val dead: Int,
    val errors: Int,
    val findings: Int,
    val fcp: Int?,
    val lcp: Int?,
) {
    val id: Int get() = index
}

data class StoryStep(
    val index: Int,
    val atMs: Int,
    /** open, go, click, type, pick, scroll, resize, rage, error, finding, away, back, leave */
    val kind: String,
    val text: String,
) {
    val id: Int get() = index
    val isProblem: Boolean get() = kind in listOf("rage", "error", "finding")
}

data class VisitStory(
    val visit: Visit?,
    val lengthMs: Int,
    val pages: List<StoryPage>,
    val steps: List<StoryStep>,
    val problems: List<VisitProblem>,
    val cut: Boolean,
    val error: String?,
    val dashboardURL: URI?,
) {
    companion object {
        operator fun invoke(j: Json, api: ApiClient): VisitStory {
            val s = j["story"]
            return VisitStory(
                visit = Visit.from(j["recording"]),
                lengthMs = s["ms"].count,
                pages = s["pages"].items.take(80).map { p ->
                    StoryPage(
                        index = p["i"].count, atMs = p["t"].count, stayedMs = p["ms"].count, route = p["route"].text(200) ?: "/",
                        device = p["dev"].text(20) ?: "", clicks = p["clicks"].count, rage = p["rage"].count, dead = p["dead"].count,
                        errors = p["errors"].count, findings = p["findings"].count, fcp = p["fcp"].countOrNil, lcp = p["lcp"].countOrNil,
                    )
                },
                steps = s["steps"].items.take(400).mapIndexed { i, st ->
                    StoryStep(i, st["t"].count, st["k"].text(20) ?: "", st["s"].text(300) ?: "")
                },
                problems = s["problems"].items.take(80).mapNotNull { p ->
                    // a story names a problem's kind `k` and its words `s`; the visit list names them `kind` and `what`
                    VisitProblem.from(Json.Obj(mapOf("kind" to p["k"], "what" to p["s"], "count" to p["n"], "route" to p["r"])))
                },
                cut = s["cut"].count == 1,
                error = j["error"].text(200),
                dashboardURL = api.link(j["dashboard_url"]),
            )
        }
    }
}

// --------------------------------------------------------------------------------------------------- the heatmap

data class PaintMetric(
    val p75: Int,
    val samples: Int,
    /** "good", "needs-improvement" or "poor" */
    val rating: String?,
) {
    companion object {
        fun from(m: Json): PaintMetric? {
            if (m["p75"].number == null) return null
            return PaintMetric(m["p75"].count, m["n"].count, m["rating"].string?.takeIf { it in listOf("good", "needs-improvement", "poor") })
        }
    }
}

data class HeatPage(
    val route: String,
    val visits: Int,
    val views: Int,
    val clicks: Int,
    val rage: Int,
    val dead: Int,
    val stayMs: Int,
    val fcp: PaintMetric?,
    val lcp: PaintMetric?,
    val ttfb: PaintMetric?,
) {
    val id: String get() = route
}

data class HeatFinding(val index: Int, val route: String?, val poor: Boolean, val title: String, val detail: List<String>) {
    val id: Int get() = index

    /** The title without the page it starts with ("/checkout: Payment failed" is "Payment failed"), for a screen that names the page under it. */
    val shortTitle: String
        get() {
            val start = (route ?: return title) + ": "
            if (!title.startsWith(start) || title.length <= start.length) return title
            return title.substring(start.length)
        }
}

data class Heat(
    val days: Int,
    val visitsTotal: Int,
    val visitsRead: Int,
    /**
     * Visits this answer could not read in time, so not in its numbers yet (watch-heat.ts readVisits `pending`), and
     * visits in them from an older story (`behind`). The dashboard asks again while either is above zero (heat-ui.ts
     * readMore); so does the Speed part.
     */
    val pending: Int,
    val behind: Int,
    val pages: List<HeatPage>,
    val findings: List<HeatFinding>,
    val problems: List<VisitProblem>,
    val dashboardURL: URI?,
) {
    constructor(j: Json, api: ApiClient) : this(
        days = if (j["days"].count in listOf(1, 7, 30)) j["days"].count else 7,
        visitsTotal = j["visits"]["total"].count,
        visitsRead = j["visits"]["read"].count,
        pending = j["visits"]["pending"].count,
        behind = j["visits"]["behind"].count,
        pages = j["pages"].items.take(200).mapNotNull { x ->
            val route = x["route"].text(200) ?: return@mapNotNull null
            HeatPage(
                route, x["visits"].count, x["views"].count, x["clicks"].count, x["rage"].count, x["dead"].count, x["stay_ms"].count,
                PaintMetric.from(x["fcp"]), PaintMetric.from(x["lcp"]), PaintMetric.from(x["ttfb"]),
            )
        },
        findings = j["findings"].items.take(50).mapIndexedNotNull { i, f ->
            val title = f["title"].text(300) ?: return@mapIndexedNotNull null
            HeatFinding(i, f["route"].text(200), f["severity"].string == "poor", title, f["detail"].items.take(8).mapNotNull { it.text(600) })
        },
        problems = j["problems"].items.take(50).mapNotNull { VisitProblem.from(it) },
        dashboardURL = api.link(j["dashboard_url"]),
    )
}

// ----------------------------------------------------------------------------------------------------- questions

data class AskAnswer(
    val answer: String?,
    /** why there is no answer: "no-model", "limit" or "failed" */
    val why: String?,
    val remainingToday: Int?,
    val upgradeURL: URI?,
) {
    constructor(j: Json, api: ApiClient) : this(
        answer = j["answer"].string?.let { if (it.isBlank()) null else prefix(it, 3000) },
        why = j["why"].string?.takeIf { it in listOf("no-model", "limit", "failed") },
        remainingToday = j["remaining_today"].countOrNil,
        upgradeURL = api.link(j["upgrade_url"]),
    )
}

object Place {
    /** A country's name in the phone's language, from its two-letter code. */
    fun name(code: String): String = try {
        Locale.Builder().setRegion(code).build().getDisplayCountry(Locale.getDefault()).ifEmpty { code }
    } catch (e: Exception) {
        code
    }

    /** A country's flag from its two-letter code. */
    fun flag(code: String): String {
        val base = 127_397
        val out = StringBuilder()
        code.uppercase(Locale.ROOT).codePoints().forEach { c ->
            val p = base + c
            if (Character.isValidCodePoint(p) && (p < 0xD800 || p > 0xDFFF)) out.appendCodePoint(p)
        }
        return out.toString()
    }
}
