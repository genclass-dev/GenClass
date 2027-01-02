// What each kind of problem is called, what it means, how it is usually fixed and what it does to a visitor: the
// dashboard's own words and order. assets/kinds.json is the iPhone app's Resources/kinds.json, both written by
// apps/ios/dev/kinds.mjs from packages/cli/src/kinds.mjs, which a test keeps equal to the dashboard page; run it when
// that changes. The port of apps/ios/GenClass/Core/Kinds.swift.
//
// Invariants:
// - Read once (Kinds.init at launch, or Kinds.load in a test), then pure. A kind the table does not have keeps its own
//   name; nothing is guessed about it. Before the table is read every kind has its own name only.

package dev.genclass.app.core

import android.content.Context

data class KindInfo(val name: String, val what: String, val fix: String)

/** What a kind does to a visitor (telemetry-worker/src/impact.ts), in the order the kinds are shown. */
enum class Impact(val raw: String) {
    /** the visitor cannot do what they came for, or gets a wrong result */
    Breaks("breaks"),

    /** they can, with a wait, a second try or something hard to read */
    Slows("slows"),

    /** it only looks wrong */
    Cosmetic("cosmetic"),
}

object Kinds {
    /** @param urgentPage pages where a kind can cost money; with `urgentKinds` and `urgentChecks`, what comes first (impact.ts URGENT) */
    private class Table(
        val types: Map<String, KindInfo> = emptyMap(),
        val checks: Map<String, KindInfo> = emptyMap(),
        val actions: Map<String, String> = emptyMap(),
        val impacts: Map<String, Impact> = emptyMap(),
        val urgentPage: Regex? = null,
        val urgentKinds: List<String> = emptyList(),
        val urgentChecks: List<String> = emptyList(),
        val few: Int = 3,
        val rageFew: Int = 5,
    )

    @Volatile private var table = Table()
    @Volatile private var loaded = false

    /** Reads assets/kinds.json once; later calls do nothing. A missing or broken file leaves every kind its own name. */
    fun init(context: Context) {
        if (loaded) return
        val text = try {
            context.assets.open("kinds.json").use { it.readBytes().toString(Charsets.UTF_8) }
        } catch (e: Exception) {
            return
        }
        load(text)
    }

    /** The table from kinds.json's text (the tests read the asset file themselves). */
    fun load(text: String) {
        val j = Json.parse(text)
        fun infos(v: Json): Map<String, KindInfo> =
            v.fields.mapValues { (_, x) -> KindInfo(x["name"].string ?: "", x["what"].string ?: "", x["fix"].string ?: "") }
        val actions = LinkedHashMap<String, String>()
        for ((k, v) in j["actions"].fields) v.string?.let { actions[k] = it }
        val impacts = HashMap<String, Impact>()
        for ((k, v) in j["types"].fields + j["checks"].fields) Impact.entries.find { it.raw == v["impact"].string }?.let { impacts[k] = it }
        val u = j["urgent"]
        table = Table(
            infos(j["types"]), infos(j["checks"]), actions, impacts,
            urgentPage = u["page"].string?.let { Regex(it, RegexOption.IGNORE_CASE) },
            urgentKinds = u["kinds"].items.mapNotNull { it.string },
            urgentChecks = u["checks"].items.mapNotNull { it.string },
            few = u["few"].count.takeIf { it > 0 } ?: 3,
            rageFew = j["rage_few"].count.takeIf { it > 0 } ?: 5,
        )
        loaded = true
    }

    /** A kind's group. One the table does not have (a newer runtime) is Slows: never folded away, never first. */
    fun impact(key: String): Impact = table.impacts[key] ?: Impact.Slows

    /** How many rage clicks in a period are one thing to fix. */
    val rageFew: Int get() = table.rageFew

    /**
     * Whether a kind comes before the others of its group (impact.ts urgent): on its three most frequent pages it can
     * cost money, it keeps failing, or it leaves the page unusable.
     */
    fun urgent(k: IssueKind): Boolean {
        val t = table
        if (k.source == Issue.Source.Check) return k.kind in t.urgentChecks && (k.kind == "page-blank" || k.count >= t.few)
        if (k.kind == "failing" && k.count >= t.few) return true
        val page = t.urgentPage ?: return false
        if (k.kind !in t.urgentKinds) return false
        val (pages, other) = k.pages.map { it.route }.partition { it.startsWith("/") }
        return (pages + other).take(3).any { page.containsMatchIn(it) }
    }

    private fun titled(key: String): String {
        val words = key.replace("_", " ").replace("-", " ")
        return words.replaceFirstChar { it.uppercase() }
    }

    /** A kind the model names (duplicate, stale, ...). */
    fun type(key: String): KindInfo =
        table.types[key] ?: KindInfo(if (key.isEmpty() || key == "(unknown)") "Other" else titled(key), "", "")

    /** A measured check (image-broken, text-invisible, ...). */
    fun check(key: String): KindInfo = table.checks[key] ?: KindInfo(if (key.isEmpty()) "Other check" else titled(key), "", "")

    fun info(issue: Issue): KindInfo = if (issue.source == Issue.Source.Check) check(issue.kind) else type(issue.kind)

    fun info(kind: IssueKind): KindInfo = if (kind.source == Issue.Source.Check) check(kind.kind) else type(kind.kind)

    /** What the runtime did, as the dashboard names it (coalesce: "Merged a repeated request"). */
    fun action(key: String): String = table.actions[key] ?: titled(key)

    /** The model's kinds in the dashboard's chart order, each with its colour's index. */
    val order: List<String> = listOf("duplicate", "stale", "failing", "slow", "conflict")
}
