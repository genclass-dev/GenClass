// What the screens show: the account's apps and each app's numbers, loaded from genclass.dev and kept in memory, with
// the last answers on disk so the app opens on the numbers it last showed and refreshes them behind. The port of
// apps/ios/GenClass/Core/Store.swift.
//
// The app is about one app at a time, the current app (the owner, 2026-12-04: "the overview should be about the one
// app"): Overview, Live, Cluks and Problems all show it, and nothing here adds numbers up across apps. With more than
// one app the person picks it (AppSwitcher, `select`).
//
// Invariants:
// - State is Compose snapshot state, read and changed on the main thread only: every function here is called on the
//   main thread, and `scope` (where the loaders run) must run there too (Dispatchers.Main.immediate). The network
//   itself runs on Dispatchers.IO (Api.kt).
// - One loader per thing at a time: a second request for the same app and period waits for the first.
// - A refresh never blanks a screen: the last numbers stay until newer ones arrive (the owner's rule for the
//   dashboard: views stay still). A failed load keeps them and sets its error next to them; a value that did not
//   change is not written again, so nothing redraws for it.
// - The disk copy holds what the dashboard itself shows for this account and nothing that signs in: it lives in the
//   app's cache folder (never backed up, see data_extraction_rules.xml), and is deleted on sign-out. It keeps the time
//   of its numbers, which `lastRefresh` shows after a launch.
// - A 401 from any call ends the session once.
// - reset() fences every load started before it: each load keeps the generation it started in and, after each
//   suspension, writes nothing (no numbers, no error, no sign-out) once reset() has moved it on. The loads it holds
//   are cancelled.
// - A request whose caller stopped waiting (a screen went away) is never stored or shown as an error (ApiError.of).
// - The current app is the one the person picked, kept on disk until sign-out; with no pick, or when the picked app
//   is no longer in the account, it is the most used one (`mainApp`).
// - The most used app is the most page loads in the overview's period, decided once: by the first refresh whose
//   period is still the one shown and whose apps have all answered, and kept on disk with the pick. After that a new
//   period, a pull, a refresh or coming back to the front never changes it (the app on screen never turns into another
//   one by itself; views stay still); it is decided again only when it leaves the account, and after sign-out.
// - Who is on the site now is a count with an age: an answer older than `liveFor` is not "now" any more, and the Live
//   badge says nothing rather than an old count. A screen that shows it redraws once when it expires (`liveUntil`,
//   LiveClock), never on a ticking timer.
// - An app whose numbers, visits or timings answer that it is no longer in the account (`Gone`) makes the list of
//   apps be asked for again, once per app, so it leaves the list and the current app falls back to one still there.

package dev.genclass.app.core

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import java.io.File
import java.time.Duration
import java.time.Instant
import java.time.temporal.ChronoUnit

/** The last answers, as the server's own JSON text, by a name, in `base`/answers. */
class DiskCache(private val base: File?) {
    companion object {
        /** The app's cache folder: never backed up, and the system may empty it when the phone is short of space. */
        fun inCacheDir(context: Context): DiskCache = DiskCache(context.applicationContext.cacheDir)
    }

    private val folder: File?
        get() = base?.let { File(it, "answers").also { dir -> dir.mkdirs() } }

    private fun file(name: String): File? {
        val safe = buildString { for (c in name) append(if (c.isLetterOrDigit() || c == '-') c else '_') }
        return folder?.let { File(it, "$safe.json") }
    }

    fun read(name: String): Json? = try {
        val f = file(name)
        if (f == null || !f.isFile) null else Json.parse(f.readBytes()).takeUnless { it.isNull }
    } catch (e: Exception) {
        null
    }

    /** Writes the whole file or nothing: the text goes to a file beside it, which then takes its name. */
    fun write(name: String, json: Json) {
        try {
            val f = file(name) ?: return
            val tmp = File(f.parentFile, f.name + ".tmp")
            tmp.writeText(json.encode(), Charsets.UTF_8)
            if (!tmp.renameTo(f)) {
                f.delete()
                if (!tmp.renameTo(f)) tmp.delete()
            }
        } catch (e: Exception) {
            // the disk copy is only a head start: without it the app opens on a refresh
        }
    }

    fun clear() {
        try {
            base?.let { File(it, "answers").deleteRecursively() }
        } catch (e: Exception) {
            // nothing more to do
        }
    }
}

data class StatsKey(val app: String, val range: StatsRange)

/** One app's use in a period, for choosing the most used app (`Store.mostUsed`). */
data class AppUsage(val id: String, val loads: Int, val last: Instant?)

class Store(private val session: Session, private val scope: CoroutineScope) {
    var overview: Overview? by mutableStateOf(null)
        private set

    /** the last overview request failed; the apps on screen (`apps`) are then the ones before it, or the disk copy's */
    var overviewError: ApiError? by mutableStateOf(null)
        private set
    var loadingOverview: Boolean by mutableStateOf(false)
        private set

    private val statsMap = mutableStateMapOf<StatsKey, AppStats>()
    private val statsErrorMap = mutableStateMapOf<StatsKey, ApiError>()
    private val visitsMap = mutableStateMapOf<String, VisitList>()
    private val visitsErrorMap = mutableStateMapOf<String, ApiError>()
    private val visitsAtMap = mutableStateMapOf<String, Instant>()
    private val heatMap = mutableStateMapOf<String, Heat>()
    private val heatErrorMap = mutableStateMapOf<String, ApiError>()

    val stats: Map<StatsKey, AppStats> get() = statsMap

    /** the last load of these numbers failed; numbers loaded before it stay in `stats` */
    val statsErrors: Map<StatsKey, ApiError> get() = statsErrorMap
    val visits: Map<String, VisitList> get() = visitsMap

    /** the last ask for these visits failed; a list asked for before it stays in `visits` (with its time in `visitsAt`) */
    val visitsErrors: Map<String, ApiError> get() = visitsErrorMap

    /** when each app's last visits answer arrived: what `liveCount` ages */
    val visitsAt: Map<String, Instant> get() = visitsAtMap
    val heats: Map<String, Heat> get() = heatMap
    val heatErrors: Map<String, ApiError> get() = heatErrorMap

    var accountDetail: AccountDetail? by mutableStateOf(null)
        private set

    /** the last account request failed (a 401 ends the session instead) */
    var accountError: ApiError? by mutableStateOf(null)
        private set

    /** when the numbers on screen were loaded: the last refresh that loaded the current app's numbers, or the disk copy's time */
    var lastRefresh: Instant? by mutableStateOf(null)
        private set

    /** the account's most used app, once known; `mainApp` is what the screens read */
    var mainAppID: String? by mutableStateOf(null)
        private set

    /** the app the person picked (AppSwitcher), kept until sign-out; `currentApp` is what the screens read */
    var pickedAppID: String? by mutableStateOf(null)
        private set

    /**
     * The first refresh of an account with several apps and no pick is still finding the most used one. No app is
     * current meanwhile (the tabs show their loading rows), so the page never shows one app and then turns into another.
     */
    var choosingMain: Boolean by mutableStateOf(false)
        private set

    /** the period the overview and the problems list show */
    var range: StatsRange by mutableStateOf(StatsRange.Day)

    private val statsLoads = HashMap<StatsKey, Job>()
    private val visitLoads = HashMap<String, Job>()

    /**
     * Moved on by reset(): a load that started in another generation writes nothing. Observed, so the main view's first
     * refresh can run again after a reset (Swift: MainView's `.task(id: store.generation)`).
     */
    var generation: Int by mutableIntStateOf(0)
        private set

    /** apps that answered `Gone`, for which the list of apps was asked for again (once each, until reset) */
    private val goneChecked = HashSet<String>()

    /** the most used app was decided (by a refresh, or kept on disk from an earlier launch): `mainAppID` stays */
    private var mainDecided = false

    companion object {
        const val sampleID = "sample"

        /** how long a count of who is on the site stays "now" without a fresh answer (the Live tab asks every 5 s) */
        val liveFor: Duration = Duration.ofSeconds(30)

        /** The current app as a pure choice: the pick when it is in the list, else the most used one, else the first. */
        fun currentApp(picked: String?, main: String?, apps: List<Project>): Project? {
            if (picked != null) apps.firstOrNull { it.id == picked }?.let { return it }
            if (main != null) apps.firstOrNull { it.id == main }?.let { return it }
            return apps.firstOrNull()
        }

        /**
         * The most used app: the most page loads; between apps with the same count, the one whose last page load is
         * the latest; then the earlier one in the list. Null for an empty list.
         */
        fun mostUsed(apps: List<AppUsage>): String? {
            var best: AppUsage? = null
            for (a in apps) {
                val b = best
                if (b == null) {
                    best = a
                    continue
                }
                if (a.loads > b.loads || (a.loads == b.loads && (a.last ?: Instant.MIN) > (b.last ?: Instant.MIN))) best = a
            }
            return best?.id
        }

        /**
         * The most used app for a refresh's own period `range`, or null when it cannot be decided yet: `range` is no
         * longer the period `shown`, or an app's numbers for it have not answered. An app whose numbers cannot come (an
         * error that trying again cannot change, such as a plan's lock: `finalFailures`) counts as no page loads; an app
         * that failed for a moment (offline) leaves the decision to the next refresh.
         */
        fun mostUsed(range: StatsRange, shown: StatsRange, apps: List<Project>, stats: Map<StatsKey, AppStats>, finalFailures: Set<String>): String? {
            if (range != shown) return null
            val rows = ArrayList<AppUsage>()
            var any = false
            for (p in apps) {
                val s = stats[StatsKey(p.id, range)]
                if (s != null) {
                    rows.add(AppUsage(p.id, s.pageLoads, s.lastEvent ?: p.lastEvent))
                    any = true
                } else if (p.id in finalFailures) {
                    rows.add(AppUsage(p.id, 0, p.lastEvent))
                } else {
                    return null
                }
            }
            return if (any) mostUsed(rows) else null
        }

        /**
         * Whether a refresh decides the most used app: not decided yet, or the one decided is no longer in the account.
         * Once decided it stays, so a new period or a pull never turns the app on screen into another one.
         */
        fun decidesMain(main: String?, decided: Boolean, apps: List<Project>): Boolean {
            if (!decided || main == null) return true
            return apps.none { it.id == main }
        }

        /** Whether an answer that arrived at `at` still says who is on the site now. */
        fun isLive(at: Instant?, now: Instant): Boolean {
            if (at == null) return false
            val age = Duration.between(at, now)
            return !age.isNegative && age < liveFor
        }

        /** The pure form of `liveUntil(app)`: an answer that arrived at `at` stops being "now" a moment after `liveFor` (so a redraw then finds it old). */
        fun liveUntil(at: Instant?): Instant? = at?.plus(liveFor)?.plusMillis(500)
    }

    init {
        restore()
    }

    val apps: List<Project> get() = overview?.projects ?: emptyList()

    fun app(id: String): Project? = apps.firstOrNull { it.id == id }

    // ------------------------------------------------------------------------------------------------ the one app

    /** The account's most used app (the most page loads in the overview's period, decided once: `decidesMain`), else the first. */
    val mainApp: Project? get() = mainAppID?.let { app(it) } ?: apps.firstOrNull()

    /**
     * The app every tab shows: the one the person picked, or the most used one while there is no pick or the picked
     * app is no longer in the account. Null only while the apps load (or the most used one is being found:
     * `choosingMain`), or when the account has none.
     */
    val currentApp: Project? get() = if (choosingMain) null else Store.currentApp(pickedAppID, mainAppID, apps)

    /** The current app's numbers for the overview's period; null while they load, or when they could not (`currentStatsError`). */
    val currentStats: AppStats? get() = currentApp?.let { stats(it.id, range) }

    /** Why the current app's numbers for the period did not load; set next to older numbers when a refresh failed. */
    val currentStatsError: ApiError? get() = currentApp?.let { statsError(it.id, range) }

    /**
     * Makes `id` the current app for every tab (AppSwitcher). The pick is kept on disk until sign-out. Its numbers for
     * the period and who is on its site are asked for at once (the loaders skip what is already in).
     */
    fun select(id: String) {
        if (app(id) == null) return
        if (pickedAppID != id) {
            pickedAppID = id
            overview?.let { writeApps(it) }
        }
        if (choosingMain) choosingMain = false
        val r = range
        scope.launch {
            loadStats(id, r)
            loadVisits(id)
        }
    }

    /** After a refresh for period `r`: which app is the most used, when it is not decided yet (`decidesMain`). */
    private fun decideMainApp(r: StatsRange) {
        if (!decidesMain(mainAppID, mainDecided, apps)) return
        val failed = apps.filter { statsError(it.id, r)?.isFinal == true }.map { it.id }.toSet()
        val id = mostUsed(r, range, apps, statsMap, failed) ?: return
        mainDecided = true
        if (id != mainAppID) mainAppID = id
    }

    // ----------------------------------------------------------------------------------------------- the overview

    /**
     * The account's apps, then each app's numbers for the overview's period (all of them: the most used app is decided
     * from them the first time, and a switch in the AppSwitcher shows numbers as new as the current app's), then who is
     * on the current app's site.
     */
    suspend fun refresh() {
        val gen = generation
        val r = range
        if (session.isSample) {
            if (overview == null) overview = Overview(Account(Json.Null), listOf(Project(sampleID, "Sample storefront")))
            loadStats(sampleID, r, force = true)
            if (gen != generation) return
            decideMainApp(r)
            if (stats(sampleID, r) != null && statsError(sampleID, r) == null) lastRefresh = Instant.now()
            return
        }
        if (session.account == null) return
        loadingOverview = true
        try {
            val o = try {
                session.api.overview()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (gen != generation) return
                if (choosingMain) choosingMain = false
                fail(e) { overviewError = it }
                return
            }
            if (gen != generation) return
            // the picked app left the account (deleted, moved, a seat that ended): the most used one is current again
            pickedAppID?.let { p -> if (o.projects.none { it.id == p }) pickedAppID = null }
            val choosing = pickedAppID == null && o.projects.size > 1 && decidesMain(mainAppID, mainDecided, o.projects)
            if (choosing != choosingMain) choosingMain = choosing
            if (overview != o) overview = o
            if (overviewError != null) overviewError = null
            coroutineScope {
                for (p in o.projects) launch { loadStats(p.id, r, force = true) }
            }
            if (gen != generation) return
            decideMainApp(r)
            // decided, or this refresh's own period is still the one shown and it could not decide (an app failed for a
            // moment): the first app stands in until the next refresh. A newer refresh for another period ends it instead.
            if (choosingMain && (mainDecided || r == range)) choosingMain = false
            val current = currentApp ?: return
            if (stats(current.id, r) != null && statsError(current.id, r) == null) lastRefresh = Instant.now()
            // who is on the current app's site now, after the numbers, so the overview never waits for it (the Live tab
            // asks every few seconds while it is in front)
            loadVisits(current.id)
        } finally {
            if (gen == generation) loadingOverview = false
        }
    }

    /**
     * The app came back to the front: everything again when the numbers are older than a minute, else only who is on
     * the current app's site now (a count from before the phone was put away is not "now").
     */
    suspend fun resume() {
        val at = lastRefresh
        if (at != null && Duration.between(at, Instant.now()) < Duration.ofSeconds(60)) {
            currentApp?.id?.let { loadVisits(it) }
        } else {
            refresh()
        }
    }

    // ------------------------------------------------------------------------------------------- one app's numbers

    suspend fun loadStats(app: String, range: StatsRange, force: Boolean = false) {
        val key = StatsKey(app, range)
        statsLoads[key]?.takeIf { !it.isCompleted }?.let {
            it.join()
            return
        }
        if (!force && statsMap[key] != null) return
        val api = session.api
        val sample = session.isSample || app == sampleID
        val gen = generation
        val job = scope.launch(start = CoroutineStart.LAZY) {
            var got: AppStats? = null
            var error: Exception? = null
            try {
                got = if (sample) api.sample(range) else api.stats(app, range)
            } catch (e: Exception) {
                error = e
            }
            if (gen != generation) return@launch
            statsLoads.remove(key)
            if (got != null) {
                if (statsMap[key] != got) statsMap[key] = got
                if (statsErrorMap[key] != null) statsErrorMap.remove(key)
            } else if (error != null) {
                fail(error) { e ->
                    statsErrorMap[key] = e
                    gone(app, e)
                }
            }
        }
        statsLoads[key] = job
        job.join()
    }

    fun stats(app: String, range: StatsRange): AppStats? = statsMap[StatsKey(app, range)]
    fun statsError(app: String, range: StatsRange): ApiError? = statsErrorMap[StatsKey(app, range)]

    // ------------------------------------------------------------------------------------------------------ visits

    /** An app's recorded visits and who is on the site now. Asked again every few seconds by the Live screen. */
    suspend fun loadVisits(app: String) {
        if (session.isSample) return
        visitLoads[app]?.takeIf { !it.isCompleted }?.let {
            it.join()
            return
        }
        val api = session.api
        val gen = generation
        val job = scope.launch(start = CoroutineStart.LAZY) {
            var got: VisitList? = null
            var error: Exception? = null
            try {
                got = api.visits(app)
            } catch (e: Exception) {
                error = e
            }
            if (gen != generation) return@launch
            visitLoads.remove(app)
            if (got != null) {
                if (visitsMap[app] != got) visitsMap[app] = got
                visitsAtMap[app] = Instant.now()
                if (visitsErrorMap[app] != null) visitsErrorMap.remove(app)
            } else if (error != null) {
                fail(error) { e ->
                    visitsErrorMap[app] = e
                    gone(app, e)
                }
            }
        }
        visitLoads[app] = job
        job.join()
    }

    /**
     * How many visitors are on one app's site now: null when no answer says (none yet, a plan without Live Watch) or
     * the last answer is older than `liveFor` (the count is not "now" any more; `visitsAt` says when it was).
     */
    fun liveCount(app: String, now: Instant = Instant.now()): Int? {
        if (!isLive(visitsAtMap[app], now)) return null
        return visitsMap[app]?.live?.size
    }

    /**
     * Visitors on the current app's site right now, for the Live tab's badge: the current app's only (no sum over
     * apps), and null when unknown or older than `liveFor`.
     */
    val liveNow: Int? get() = currentApp?.let { liveCount(it.id) }

    /**
     * When `app`'s count of who is on the site stops being "now" (its answer's time plus `liveFor`, and a moment), or
     * null without an answer: a screen that shows the count redraws once then (LiveClock), so an old count goes away
     * without a ticking timer.
     */
    fun liveUntil(app: String): Instant? = liveUntil(visitsAtMap[app])

    /**
     * The live poll for `app` is failing: the error of its last ask while an older list is still on screen (the list
     * stays, views stay still; a screen says it is not updated since `visitsAt[app]`). Null while the polls succeed.
     */
    fun livePollError(app: String): ApiError? = if (visitsMap[app] == null) null else visitsErrorMap[app]

    suspend fun loadHeat(app: String, force: Boolean = false) {
        if (session.isSample) return
        if (!force && heatMap[app] != null) return
        val gen = generation
        // asking again: the last failure is not what this part shows any more (numbers on screen stay)
        if (heatErrorMap[app] != null) heatErrorMap.remove(app)
        try {
            val h = session.api.heat(app)
            if (gen != generation) return
            if (heatMap[app] != h) heatMap[app] = h
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (gen != generation) return
            fail(e) { err ->
                heatErrorMap[app] = err
                gone(app, err)
            }
        }
    }

    /** The account's plan, team and limits (GET /api/cli/account). A 401 ends the session, as from every other call. */
    suspend fun loadAccount() {
        if (session.account == null) return
        val gen = generation
        try {
            val d = session.api.account()
            if (gen != generation) return
            if (accountDetail != d) accountDetail = d
            if (accountError != null) accountError = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (gen != generation) return
            fail(e) { accountError = it }
        }
    }

    // -------------------------------------------------------------------------------------------- errors and reset

    /** Keeps an error to show, ends the session on a 401, and drops a cancelled request without a word. */
    private fun fail(error: Throwable, keep: (ApiError) -> Unit) {
        val e = ApiError.of(error) ?: return
        if (e.kind == ApiError.Kind.SignedOut) {
            session.sessionEnded()
            reset()
            return
        }
        keep(e)
    }

    /**
     * `app` answered that it is no longer in the account (deleted, moved, a seat that ended): the list of apps is asked
     * for again, once for that app, so it leaves the list and the current app falls back to one still there. Once: a
     * server that still lists it cannot make the phone ask in a loop.
     */
    private fun gone(app: String, e: ApiError) {
        if (e.kind != ApiError.Kind.Gone || app == sampleID || this.app(app) == null || app in goneChecked) return
        goneChecked.add(app)
        scope.launch { refresh() }
    }

    /** Forgets everything: on sign-out, and when the person changes. Loads still on their way write nothing after it. */
    fun reset() {
        generation += 1
        goneChecked.clear()
        for (t in statsLoads.values) t.cancel()
        for (t in visitLoads.values) t.cancel()
        statsLoads.clear()
        visitLoads.clear()
        overview = null
        overviewError = null
        loadingOverview = false
        statsMap.clear()
        statsErrorMap.clear()
        visitsMap.clear()
        visitsErrorMap.clear()
        visitsAtMap.clear()
        heatMap.clear()
        heatErrorMap.clear()
        accountDetail = null
        accountError = null
        lastRefresh = null
        mainAppID = null
        mainDecided = false
        choosingMain = false
        pickedAppID = null
    }

    // ------------------------------------------------------------------------------------------------- disk copy

    /** Keeps the list of apps, the pick and each app's numbers for the next launch. Called when the app goes to the background. */
    fun persist() {
        val o = overview
        if (session.account == null || o == null) return
        writeApps(o)
        for ((key, s) in statsMap) {
            if (o.projects.any { it.id == key.app }) session.cache.write("stats-${key.app}-${key.range.raw}", s.source)
        }
    }

    /** The apps, the most used and the picked one, and the time of the numbers on screen. */
    private fun writeApps(o: Overview) {
        if (session.account == null) return
        session.cache.write(
            "apps",
            Json.obj(
                "account" to o.account.id,
                "apps" to o.projects.map { Json.obj("id" to it.id, "name" to it.name) },
                "main" to mainAppID,
                "picked" to pickedAppID,
                "at" to lastRefresh?.truncatedTo(ChronoUnit.SECONDS)?.toString(),
            ),
        )
    }

    private fun restore() {
        val account = session.account ?: return
        val j = session.cache.read("apps") ?: return
        if (j["account"].string != account.id) return
        val projects = j["apps"].items.mapNotNull { a ->
            val id = a["id"].string ?: return@mapNotNull null
            val name = a["name"].string ?: return@mapNotNull null
            Project(id, name)
        }
        if (projects.isEmpty()) return
        overview = Overview(account, projects)
        // decided at an earlier launch: kept, so the app opens on the app it showed last
        j["main"].string?.let { main ->
            if (projects.any { it.id == main }) {
                mainAppID = main
                mainDecided = true
            }
        }
        j["picked"].string?.let { picked -> if (projects.any { it.id == picked }) pickedAppID = picked }
        // the disk copy's numbers are as old as this: "Updated 2 days ago", never "now"
        lastRefresh = j["at"].date
        val api = session.api
        for (p in projects) {
            for (r in StatsRange.entries) {
                session.cache.read("stats-${p.id}-${r.raw}")?.let { statsMap[StatsKey(p.id, r)] = AppStats(it, api) }
            }
        }
    }
}
