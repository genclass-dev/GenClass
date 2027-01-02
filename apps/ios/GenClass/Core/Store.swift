// What the screens show: the account's apps and each app's numbers, loaded from genclass.dev and kept in memory, with
// the last answers on disk so the app opens on the numbers it last showed and refreshes them behind.
//
// The app is about one app at a time, the current app (the owner, 2026-12-04: "the overview should be about the one
// app"): Overview, Live, Cluks and Problems all show it, and nothing here adds numbers up across apps. With more than
// one app the person picks it (AppSwitcher, `select`).
//
// Invariants:
// - One loader per thing at a time: a second request for the same app and period waits for the first.
// - A refresh never blanks a screen: the last numbers stay until newer ones arrive (the owner's rule for the
//   dashboard: views stay still). A failed load keeps them and sets its error next to them; a value that did not
//   change is not written again, so nothing redraws for it.
// - The disk copy holds what the dashboard itself shows for this account and nothing that signs in: it lives in the
//   app's caches folder, is excluded from backups by the system, and is deleted on sign-out. It keeps the time of its
//   numbers, which `lastRefresh` shows after a launch.
// - A 401 from any call ends the session once.
// - reset() fences every load started before it: each load keeps the generation it started in and, after each await,
//   writes nothing (no numbers, no error, no sign-out) once reset() has moved it on. The loads it holds are cancelled.
// - A request whose caller stopped waiting (a screen went away) is never stored or shown as an error (APIError.of).
// - The current app is the one the person picked, kept on disk until sign-out; with no pick, or when the picked app
//   is no longer in the account, it is the most used one (`mainApp`).
// - The most used app is the most page loads in the overview's period, decided once: by the first refresh whose
//   period is still the one shown and whose apps have all answered, and kept on disk with the pick. After that a new
//   period, a pull, a refresh or coming back to the front never changes it (the app on screen never turns into another
//   one by itself; views stay still); it is decided again only when it leaves the account, and after sign-out.
// - Who is on the site now is a count with an age: an answer older than `liveFor` is not "now" any more, and the Live
//   badge says nothing rather than an old count. A screen that shows it redraws once when it expires (`liveUntil`),
//   never on a ticking timer.
// - An app whose numbers, visits or timings answer that it is no longer in the account (`.gone`) makes the list of
//   apps be asked for again, once per app, so it leaves the list and the current app falls back to one still there.

import Foundation
import Observation

/** The last answers, as the server's own JSON bytes, by a name. */
enum DiskCache {
    private static var folder: URL? {
        guard let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else { return nil }
        let dir = base.appendingPathComponent("answers", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private static func file(_ name: String) -> URL? {
        let safe = name.map { $0.isLetter || $0.isNumber || $0 == "-" ? $0 : "_" }
        return folder?.appendingPathComponent(String(safe) + ".json")
    }

    static func read(_ name: String) -> JSON? {
        guard let url = file(name), let data = try? Data(contentsOf: url) else { return nil }
        let j = JSON(data: data)
        return j.isNull ? nil : j
    }

    static func write(_ name: String, _ json: JSON) {
        guard let url = file(name) else { return }
        try? json.data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func clear() {
        if let folder { try? FileManager.default.removeItem(at: folder) }
    }
}

struct StatsKey: Hashable, Sendable {
    var app: String
    var range: StatsRange
}

@MainActor
@Observable
final class Store {
    private let session: Session

    private(set) var overview: Overview?
    /** the last overview request failed; the apps on screen (`apps`) are then the ones before it, or the disk copy's */
    private(set) var overviewError: APIError?
    private(set) var loadingOverview = false

    private(set) var stats: [StatsKey: AppStats] = [:]
    /** the last load of these numbers failed; numbers loaded before it stay in `stats` */
    private(set) var statsErrors: [StatsKey: APIError] = [:]
    private(set) var visits: [String: VisitList] = [:]
    /** the last ask for these visits failed; a list asked for before it stays in `visits` (with its time in `visitsAt`) */
    private(set) var visitsErrors: [String: APIError] = [:]
    /** when each app's last visits answer arrived: what `liveCount` ages */
    private(set) var visitsAt: [String: Date] = [:]
    private(set) var heats: [String: Heat] = [:]
    private(set) var heatErrors: [String: APIError] = [:]
    private(set) var accountDetail: AccountDetail?
    /** the last account request failed (a 401 ends the session instead) */
    private(set) var accountError: APIError?
    /** when the numbers on screen were loaded: the last refresh that loaded the current app's numbers, or the disk copy's time */
    private(set) var lastRefresh: Date?
    /** the account's most used app, once known; `mainApp` is what the screens read */
    private(set) var mainAppID: String?
    /** the app the person picked (AppSwitcher), kept until sign-out; `currentApp` is what the screens read */
    private(set) var pickedAppID: String?
    /**
     * The first refresh of an account with several apps and no pick is still finding the most used one. No app is
     * current meanwhile (the tabs show their loading rows), so the page never shows one app and then turns into another.
     */
    private(set) var choosingMain = false

    /** the period the overview and the problems list show */
    var range: StatsRange = .day

    @ObservationIgnored private var statsLoads: [StatsKey: Task<Void, Never>] = [:]
    @ObservationIgnored private var visitLoads: [String: Task<Void, Never>] = [:]
    /**
     * Moved on by reset(): a load that started in another generation writes nothing. Observed, so the tabs' first
     * refresh runs again after a reset (MainView `.task(id:)`) whichever of the two came first.
     */
    private(set) var generation = 0
    /** apps that answered `.gone`, for which the list of apps was asked for again (once each, until reset) */
    @ObservationIgnored private var goneChecked: Set<String> = []
    /** the most used app was decided (by a refresh, or kept on disk from an earlier launch): `mainAppID` stays */
    @ObservationIgnored private var mainDecided = false

    nonisolated static let sampleID = "sample"
    /** how long a count of who is on the site stays "now" without a fresh answer (the Live tab asks every 5 s) */
    nonisolated static let liveFor: TimeInterval = 30

    init(session: Session) {
        self.session = session
        restore()
    }

    var apps: [Project] { overview?.projects ?? [] }

    func app(_ id: String) -> Project? { apps.first { $0.id == id } }

    // ------------------------------------------------------------------------------------------------ the one app

    /** The account's most used app (the most page loads in the overview's period, decided once: `decidesMain`), else the first. */
    var mainApp: Project? { mainAppID.flatMap { app($0) } ?? apps.first }

    /**
     * The app every tab shows: the one the person picked, or the most used one while there is no pick or the picked
     * app is no longer in the account. Nil only while the apps load, or when the account has none.
     */
    var currentApp: Project? { choosingMain ? nil : Self.currentApp(picked: pickedAppID, main: mainAppID, in: apps) }

    /** The current app as a pure choice: the pick when it is in the list, else the most used one, else the first. */
    nonisolated static func currentApp(picked: String?, main: String?, in apps: [Project]) -> Project? {
        if let picked, let a = apps.first(where: { $0.id == picked }) { return a }
        if let main, let a = apps.first(where: { $0.id == main }) { return a }
        return apps.first
    }

    /** The current app's numbers for the overview's period; nil while they load, or when they could not (`currentStatsError`). */
    var currentStats: AppStats? { currentApp.flatMap { stats($0.id, range) } }

    /** Why the current app's numbers for the period did not load; set next to older numbers when a refresh failed. */
    var currentStatsError: APIError? { currentApp.flatMap { statsError($0.id, range) } }

    /**
     * Makes `id` the current app for every tab (AppSwitcher). The pick is kept on disk until sign-out. Its numbers for
     * the period and who is on its site are asked for at once (the loaders skip what is already in).
     */
    func select(_ id: String) {
        guard app(id) != nil else { return }
        if pickedAppID != id {
            pickedAppID = id
            if let o = overview { writeApps(o) }
        }
        if choosingMain { choosingMain = false }
        let r = range
        Task {
            await self.loadStats(id, r)
            await self.loadVisits(id)
        }
    }

    /**
     * The most used app: the most page loads; between apps with the same count, the one whose last page load is the
     * latest; then the earlier one in the list. Nil for an empty list.
     */
    nonisolated static func mostUsed(_ apps: [(id: String, loads: Int, last: Date?)]) -> String? {
        var best: (id: String, loads: Int, last: Date?)?
        for a in apps {
            guard let b = best else {
                best = a
                continue
            }
            if a.loads > b.loads || (a.loads == b.loads && (a.last ?? .distantPast) > (b.last ?? .distantPast)) { best = a }
        }
        return best?.id
    }

    /**
     * The most used app for a refresh's own period `r`, or nil when it cannot be decided yet: `r` is no longer the
     * period shown, or an app's numbers for `r` have not answered. An app whose numbers cannot come (an error that
     * trying again cannot change, such as a plan's lock: `finalFailures`) counts as no page loads; an app that failed
     * for a moment (offline) leaves the decision to the next refresh.
     */
    nonisolated static func mostUsed(in r: StatsRange, shown: StatsRange, apps: [Project], stats: [StatsKey: AppStats], finalFailures: Set<String>) -> String? {
        guard r == shown else { return nil }
        var rows: [(id: String, loads: Int, last: Date?)] = []
        var any = false
        for p in apps {
            if let s = stats[StatsKey(app: p.id, range: r)] {
                rows.append((p.id, s.pageLoads, s.lastEvent ?? p.lastEvent))
                any = true
            } else if finalFailures.contains(p.id) {
                rows.append((p.id, 0, p.lastEvent))
            } else {
                return nil
            }
        }
        return any ? mostUsed(rows) : nil
    }

    /**
     * Whether a refresh decides the most used app: not decided yet, or the one decided is no longer in the account.
     * Once decided it stays, so a new period or a pull never turns the app on screen into another one.
     */
    nonisolated static func decidesMain(_ main: String?, decided: Bool, in apps: [Project]) -> Bool {
        guard decided, let main else { return true }
        return !apps.contains { $0.id == main }
    }

    /** After a refresh for period `r`: which app is the most used, when it is not decided yet (`decidesMain`). */
    private func decideMainApp(_ r: StatsRange) {
        guard Self.decidesMain(mainAppID, decided: mainDecided, in: apps) else { return }
        let failed = Set(apps.filter { statsError($0.id, r)?.isFinal == true }.map(\.id))
        guard let id = Self.mostUsed(in: r, shown: range, apps: apps, stats: stats, finalFailures: failed) else { return }
        mainDecided = true
        if id != mainAppID { mainAppID = id }
    }

    // ----------------------------------------------------------------------------------------------- the overview

    /**
     * The account's apps, then each app's numbers for the overview's period (all of them: the most used app is decided
     * from them the first time, and a switch in the AppSwitcher shows numbers as new as the current app's), then who is
     * on the current app's site.
     */
    func refresh() async {
        let gen = generation
        let r = range
        if session.isSample {
            if overview == nil { overview = Overview(account: Account(json: .null), projects: [Project(id: Self.sampleID, name: "Sample storefront")]) }
            await loadStats(Self.sampleID, r, force: true)
            guard gen == generation else { return }
            decideMainApp(r)
            if stats(Self.sampleID, r) != nil, statsError(Self.sampleID, r) == nil { lastRefresh = Date() }
            return
        }
        guard session.account != nil else { return }
        loadingOverview = true
        defer { if gen == generation { loadingOverview = false } }
        let o: Overview
        do {
            o = try await session.api.overview()
        } catch {
            guard gen == generation else { return }
            if choosingMain { choosingMain = false }
            fail(error) { self.overviewError = $0 }
            return
        }
        guard gen == generation else { return }
        // the picked app left the account (deleted, moved, a seat that ended): the most used one is current again
        if let p = pickedAppID, !o.projects.contains(where: { $0.id == p }) { pickedAppID = nil }
        let choosing = pickedAppID == nil && o.projects.count > 1 && Self.decidesMain(mainAppID, decided: mainDecided, in: o.projects)
        if choosing != choosingMain { choosingMain = choosing }
        if overview != o { overview = o }
        if overviewError != nil { overviewError = nil }
        await withTaskGroup(of: Void.self) { group in
            for p in o.projects {
                group.addTask { await self.loadStats(p.id, r, force: true) }
            }
        }
        guard gen == generation else { return }
        decideMainApp(r)
        // decided, or this refresh's own period is still the one shown and it could not decide (an app failed for a
        // moment): the first app stands in until the next refresh. A newer refresh for another period ends it instead.
        if choosingMain, mainDecided || r == range { choosingMain = false }
        guard let current = currentApp else { return }
        if stats(current.id, r) != nil, statsError(current.id, r) == nil { lastRefresh = Date() }
        // who is on the current app's site now, after the numbers, so the overview never waits for it (the Live tab
        // asks every few seconds while it is in front)
        await loadVisits(current.id)
    }

    /**
     * The app came back to the front: everything again when the numbers are older than a minute, else only who is on
     * the current app's site now (a count from before the phone was put away is not "now").
     */
    func resume() async {
        if let at = lastRefresh, Date().timeIntervalSince(at) < 60 {
            if let id = currentApp?.id { await loadVisits(id) }
        } else {
            await refresh()
        }
    }

    // ------------------------------------------------------------------------------------------- one app's numbers

    func loadStats(_ app: String, _ range: StatsRange, force: Bool = false) async {
        let key = StatsKey(app: app, range: range)
        if let running = statsLoads[key] {
            await running.value
            return
        }
        if !force, stats[key] != nil { return }
        let api = session.api
        let sample = session.isSample || app == Self.sampleID
        let gen = generation
        let task = Task {
            let result: Result<AppStats, Error>
            do { result = .success(try await (sample ? api.sample(range: range) : api.stats(app: app, range: range))) } catch { result = .failure(error) }
            guard gen == self.generation else { return }
            self.statsLoads[key] = nil
            switch result {
            case .success(let s):
                if self.stats[key] != s { self.stats[key] = s }
                if self.statsErrors[key] != nil { self.statsErrors[key] = nil }
            case .failure(let error):
                self.fail(error) { e in
                    self.statsErrors[key] = e
                    self.gone(app, e)
                }
            }
        }
        statsLoads[key] = task
        await task.value
    }

    func stats(_ app: String, _ range: StatsRange) -> AppStats? { stats[StatsKey(app: app, range: range)] }
    func statsError(_ app: String, _ range: StatsRange) -> APIError? { statsErrors[StatsKey(app: app, range: range)] }

    // ------------------------------------------------------------------------------------------------------ visits

    /** An app's recorded visits and who is on the site now. Asked again every few seconds by the Live screen. */
    func loadVisits(_ app: String) async {
        guard !session.isSample else { return }
        if let running = visitLoads[app] {
            await running.value
            return
        }
        let api = session.api
        let gen = generation
        let task = Task {
            let result: Result<VisitList, Error>
            do { result = .success(try await api.visits(app: app)) } catch { result = .failure(error) }
            guard gen == self.generation else { return }
            self.visitLoads[app] = nil
            switch result {
            case .success(let v):
                if self.visits[app] != v { self.visits[app] = v }
                self.visitsAt[app] = Date()
                if self.visitsErrors[app] != nil { self.visitsErrors[app] = nil }
            case .failure(let error):
                self.fail(error) { e in
                    self.visitsErrors[app] = e
                    self.gone(app, e)
                }
            }
        }
        visitLoads[app] = task
        await task.value
    }

    /** Whether an answer that arrived at `at` still says who is on the site now. */
    nonisolated static func isLive(_ at: Date?, now: Date) -> Bool {
        guard let at else { return false }
        let age = now.timeIntervalSince(at)
        return age >= 0 && age < liveFor
    }

    /**
     * How many visitors are on one app's site now: nil when no answer says (none yet, a plan without Live Watch) or the
     * last answer is older than `liveFor` (the count is not "now" any more; `visitsAt` says when it was).
     */
    func liveCount(_ app: String, now: Date = Date()) -> Int? {
        guard Self.isLive(visitsAt[app], now: now), let live = visits[app]?.live else { return nil }
        return live.count
    }

    /**
     * Visitors on the current app's site right now, for the Live tab's badge: the current app's only (no sum over
     * apps), and nil when unknown or older than `liveFor`.
     */
    var liveNow: Int? { currentApp.flatMap { liveCount($0.id) } }

    /**
     * When `app`'s count of who is on the site stops being "now" (its answer's time plus `liveFor`, and a moment), or
     * nil without an answer: a screen that shows the count redraws once then (LiveClock), so an old count goes away
     * without a ticking timer.
     */
    func liveUntil(_ app: String) -> Date? { Self.liveUntil(visitsAt[app]) }

    /** The pure form: an answer that arrived at `at` stops being "now" a moment after `liveFor` (so a redraw then finds it old). */
    nonisolated static func liveUntil(_ at: Date?) -> Date? {
        at.map { $0.addingTimeInterval(liveFor + 0.5) }
    }

    /**
     * The live poll for `app` is failing: the error of its last ask while an older list is still on screen (the list
     * stays, views stay still; a screen says it is not updated since `visitsAt[app]`). Nil while the polls succeed.
     */
    func livePollError(_ app: String) -> APIError? {
        visits[app] == nil ? nil : visitsErrors[app]
    }

    func loadHeat(_ app: String, force: Bool = false) async {
        guard !session.isSample else { return }
        if !force, heats[app] != nil { return }
        let gen = generation
        // asking again: the last failure is not what this part shows any more (numbers on screen stay)
        if heatErrors[app] != nil { heatErrors[app] = nil }
        do {
            let h = try await session.api.heat(app: app)
            guard gen == generation else { return }
            if heats[app] != h { heats[app] = h }
        } catch {
            guard gen == generation else { return }
            fail(error) { e in
                self.heatErrors[app] = e
                self.gone(app, e)
            }
        }
    }

    /** The account's plan, team and limits (GET /api/cli/account). A 401 ends the session, as from every other call. */
    func loadAccount() async {
        guard session.account != nil else { return }
        let gen = generation
        do {
            let d = try await session.api.account()
            guard gen == generation else { return }
            if accountDetail != d { accountDetail = d }
            if accountError != nil { accountError = nil }
        } catch {
            guard gen == generation else { return }
            fail(error) { self.accountError = $0 }
        }
    }

    // -------------------------------------------------------------------------------------------- errors and reset

    /** Keeps an error to show, ends the session on a 401, and drops a cancelled request without a word. */
    private func fail(_ error: Error, _ keep: (APIError) -> Void) {
        guard let e = APIError.of(error) else { return }
        if e.kind == .signedOut {
            session.sessionEnded()
            reset()
            return
        }
        keep(e)
    }

    /**
     * `app` answered that it is no longer in the account (deleted, moved, a seat that ended): the list of apps is asked
     * for again, once for that app, so it leaves the list and the current app falls back to one still there. Once:
     * a server that still lists it cannot make the phone ask in a loop.
     */
    private func gone(_ app: String, _ e: APIError) {
        guard e.kind == .gone, app != Self.sampleID, self.app(app) != nil, !goneChecked.contains(app) else { return }
        goneChecked.insert(app)
        Task { await self.refresh() }
    }

    /** Forgets everything: on sign-out, and when the person changes. Loads still on their way write nothing after it. */
    func reset() {
        generation += 1
        goneChecked = []
        for t in statsLoads.values { t.cancel() }
        for t in visitLoads.values { t.cancel() }
        statsLoads = [:]
        visitLoads = [:]
        overview = nil
        overviewError = nil
        loadingOverview = false
        stats = [:]
        statsErrors = [:]
        visits = [:]
        visitsErrors = [:]
        visitsAt = [:]
        heats = [:]
        heatErrors = [:]
        accountDetail = nil
        accountError = nil
        lastRefresh = nil
        mainAppID = nil
        mainDecided = false
        choosingMain = false
        pickedAppID = nil
    }

    // ------------------------------------------------------------------------------------------------- disk copy

    /** Keeps the list of apps, the pick and each app's numbers for the next launch. Called when the app goes to the background. */
    func persist() {
        guard session.account != nil, let o = overview else { return }
        writeApps(o)
        for (key, s) in stats where o.projects.contains(where: { $0.id == key.app }) {
            DiskCache.write("stats-\(key.app)-\(key.range.rawValue)", s.source)
        }
    }

    /** The apps, the most used and the picked one, and the time of the numbers on screen. */
    private func writeApps(_ o: Overview) {
        guard session.account != nil else { return }
        let apps: [JSON] = o.projects.map { .object(["id": .string($0.id), "name": .string($0.name)]) }
        DiskCache.write("apps", .object([
            "account": .string(o.account.id),
            "apps": .array(apps),
            "main": mainAppID.map { .string($0) } ?? .null,
            "picked": pickedAppID.map { .string($0) } ?? .null,
            "at": lastRefresh.map { .string($0.ISO8601Format()) } ?? .null,
        ]))
    }

    private func restore() {
        guard let account = session.account, let j = DiskCache.read("apps"), j["account"].string == account.id else { return }
        let projects = j["apps"].items.compactMap { a -> Project? in
            guard let id = a["id"].string, let name = a["name"].string else { return nil }
            return Project(id: id, name: name)
        }
        guard !projects.isEmpty else { return }
        overview = Overview(account: account, projects: projects)
        // decided at an earlier launch: kept, so the app opens on the app it showed last
        if let main = j["main"].string, projects.contains(where: { $0.id == main }) {
            mainAppID = main
            mainDecided = true
        }
        if let picked = j["picked"].string, projects.contains(where: { $0.id == picked }) { pickedAppID = picked }
        // the disk copy's numbers are as old as this: "Updated 2 days ago", never "now"
        lastRefresh = j["at"].date
        let api = session.api
        for p in projects {
            for r in StatsRange.allCases {
                if let saved = DiskCache.read("stats-\(p.id)-\(r.rawValue)") { stats[StatsKey(app: p.id, range: r)] = AppStats(json: saved, api: api) }
            }
        }
    }
}
