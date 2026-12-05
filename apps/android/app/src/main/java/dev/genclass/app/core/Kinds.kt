// What each kind of problem is called, what it means and how it is usually fixed: the dashboard's own words.
// assets/kinds.json is the iPhone app's Resources/kinds.json, written from packages/cli/src/kinds.mjs (TYPES, CHECKS,
// ACTION_NAMES), which a test keeps word for word equal to the dashboard page; regenerate it with
// apps/ios/dev/kinds.mjs and copy it here when those change. The port of apps/ios/GenClass/Core/Kinds.swift.
//
// Invariants:
// - Read once (Kinds.init at launch, or Kinds.load in a test), then pure. A kind the table does not have keeps its own
//   name; nothing is guessed about it. Before the table is read every kind has its own name only.

package dev.genclass.app.core

import android.content.Context

data class KindInfo(val name: String, val what: String, val fix: String)

object Kinds {
    private class Table(val types: Map<String, KindInfo>, val checks: Map<String, KindInfo>, val actions: Map<String, String>)

    @Volatile private var table = Table(emptyMap(), emptyMap(), emptyMap())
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
        table = Table(infos(j["types"]), infos(j["checks"]), actions)
        loaded = true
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
