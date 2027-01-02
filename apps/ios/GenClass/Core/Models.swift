// What genclass.dev answers, as the app reads it. Each type is built from the server's JSON the way the genclass
// command builds its own (packages/cli/src/api.mjs), so a field the server leaves out is empty here, never an error.
//
// Invariants:
// - Plain values, Sendable. Text from the server is data: it is cut to a length and shown, never run or parsed further.
// - Keys are the server's own (telemetry-worker/src/dashboard.ts stats, src/watch.ts, src/cli.ts).
// - A number made from the answer (a problem kind's count, pages per visit, the line under Fixed live, what arrived
//   without a page) is made the way the dashboard page makes it (telemetry-worker/src/pages.ts, named at each one),
//   so the phone and the website never show two numbers for the same thing. Nothing is added up across apps.

import Foundation

struct Account: Sendable, Equatable, Codable {
    var id: String
    var email: String?
    var githubLogin: String?

    init(json: JSON) {
        id = json["id"].string ?? ""
        email = json["email"].text(200)
        githubLogin = json["github_login"].text(60)
    }

    /** How the account is named on screen: its email, else its GitHub login. */
    var label: String { email ?? githubLogin.map { "@\($0)" } ?? "GenClass account" }
}

struct Plan: Sendable, Equatable {
    var id: String
    var name: String
    /** "paid", "comp" (GenClass's grant), "open", or nil for Free */
    var source: String?
    /** the account works under its team's plan, not one of its own (the overview's `via: "team"`, cli.ts workingAccess) */
    var viaTeam: Bool

    init?(json: JSON) {
        guard let id = json["id"].text(40) else { return nil }
        self.id = id
        name = json["name"].text(40) ?? id
        source = json["source"].text(20)
        viaTeam = json["via"].string == "team"
    }
}

struct Project: Sendable, Equatable, Identifiable {
    var id: String
    var name: String
    var dashboardURL: URL?
    var created: Date?
    var lastEvent: Date?
    /** an app of a team this account is a member of: it can be read, its owner changes it */
    var shared: Bool
    var plan: Plan?
    var needsPlan: Bool

    init?(json: JSON, api: APIClient) {
        guard let id = json["id"].string, !id.isEmpty else { return nil }
        self.id = id
        name = json["name"].text(80) ?? "unnamed"
        dashboardURL = api.link(json["dashboard_url"])
        created = json["created"].date
        lastEvent = json["last_event"].date
        shared = json["shared"].flag
        plan = Plan(json: json["plan"])
        needsPlan = json["needs_plan"].flag
    }

    init(id: String, name: String) {
        self.id = id
        self.name = name
        shared = false
        needsPlan = false
    }
}

struct Overview: Sendable, Equatable {
    var account: Account
    var plan: Plan?
    var projects: [Project]
    var billingURL: URL?
    /** whether this server has a model for questions */
    var hasModel: Bool

    init(json: JSON, api: APIClient) {
        account = Account(json: json["account"])
        plan = Plan(json: json["plan"])
        projects = json["projects"].items.compactMap { Project(json: $0, api: api) }
        billingURL = api.link(json["billing_url"])
        hasModel = json["suggestions"]["model"].flag
    }

    init(account: Account, projects: [Project]) {
        self.account = account
        self.projects = projects
        hasModel = false
    }
}

enum StatsRange: String, Sendable, CaseIterable, Identifiable {
    case day = "24h"
    case week = "7d"
    case month = "30d"

    var id: String { rawValue }
    var short: String { self == .day ? "24h" : self == .week ? "7 days" : "30 days" }
    /** the dashboard's own words (telemetry-worker/src/pages.ts RANGE), lower-cased for the middle of a line */
    var inWords: String { self == .day ? "in the last 24 hours" : self == .week ? "in the last 7 days" : "in the last 30 days" }
    var before: String { self == .day ? "the 24 hours before" : self == .week ? "the previous 7 days" : "the previous 30 days" }
}

struct KeyCount: Sendable, Equatable, Identifiable {
    var key: String
    var count: Int
    var id: String { key }

    static func list(_ json: JSON, max: Int = 200) -> [KeyCount] {
        json.items.prefix(max).compactMap { x in
            guard let k = x["key"].string else { return nil }
            return KeyCount(key: String(k.prefix(300)), count: x["count"].count)
        }
    }
}

/** A problem on a page: the server's key is "kind TAB page". The rows of an app's Problems part. */
struct Issue: Sendable, Equatable, Identifiable {
    enum Source: Sendable, Equatable { case found, possible, check }
    var kind: String
    var route: String
    var count: Int
    var source: Source
    var id: String { "\(source)|\(kind)|\(route)" }

    static func list(_ pairs: [KeyCount], source: Source) -> [Issue] {
        pairs.compactMap { p in
            let parts = p.key.split(separator: "\t", maxSplits: 1, omittingEmptySubsequences: false)
            guard let kind = parts.first, !kind.isEmpty else { return nil }
            return Issue(kind: String(kind), route: parts.count > 1 ? String(parts[1]) : "", count: p.count, source: source)
        }
    }
}

/**
 * One kind of problem in the period, all its pages together: a card of the dashboard's "To fix" and Problems
 * (pages.ts problemList). Its count is the kind's whole count in the period, from the server's per-kind list
 * (detect_diagnosis, check_kind), so it includes the times that came without a page.
 */
struct IssueKind: Sendable, Equatable, Identifiable {
    var kind: String
    /** `.found` (the model's) or `.check` (a measured check) */
    var source: Issue.Source
    var count: Int
    /** the pages it happened on, the most first (pages.ts whereFor); may be empty when none came with a page */
    var pages: [Issue]
    var id: String { "\(source)|\(kind)" }
    var impact: Impact { Kinds.impact(kind) }

    /** The kind as one Issue for the problem sheet: its whole count, on its page when it had only one, else "". */
    var issue: Issue { Issue(kind: kind, route: pages.count == 1 ? pages[0].route : "", count: count, source: source) }
}

/**
 * Past the plan's problems a month (Free: 5,000; dashboard.ts holdProblems, `locked.limit`): the lists stop at the day
 * that took it past, and the `held` problems found since are in the totals and charts only. The dashboard's banner
 * says so (pages.ts limitLock); an empty list then never reads as "no problems".
 */
struct ProblemsLimit: Sendable, Equatable {
    var limit: Int
    var used: Int
    var held: Int
    /** the day the lists stop (a UTC day, as that calendar day on the phone) */
    var from: Date?
    var plan: String?
    var price: String?
    var trialDays: Int?
    var upgradeURL: URL?

    init?(json: JSON, api: APIClient) {
        guard case .object = json, json["limit"].number != nil else { return nil }
        limit = json["limit"].count
        used = json["used"].count
        held = json["held"].count
        from = json["from"].date
        plan = json["plan"].text(40)
        price = json["price"].text(60)
        let days = json["trial_days"].count
        trialDays = days > 0 ? days : nil
        upgradeURL = api.link(json["upgrade_url"])
    }
}

struct SeriesPoint: Sendable, Equatable, Identifiable {
    var bucket: String
    /**
     * Where the bucket goes on a chart binned by the phone's calendar: an hour bucket is its UTC hour (shown in the
     * phone's time, as the dashboard does); a day bucket is the start of that same calendar day in the phone's time
     * zone (Dates.day), so "2026-12-03" charts and reads as Dec 3 everywhere, as on the dashboard.
     */
    var date: Date?
    var pageLoads: Int
    var found: Int
    var handled: Int
    var possible: Int
    var checks: Int
    var views: Int
    var visits: Int
    /** problems of each kind in this bucket */
    var kinds: [String: Int] = [:]
    var id: String { bucket }
}

struct RecentEvent: Sendable, Equatable, Identifiable {
    var index: Int
    var at: Date?
    var route: String
    var kind: String
    var confidence: Double?
    var tier: String
    var executed: Bool
    var ran: String?
    var id: Int { index }

    /** Whether GenClass itself did something on the page (the dashboard's own rule, packages/cli/src/kinds.mjs didAct). */
    var acted: Bool {
        guard tier == "acted", executed, let ran, !ran.isEmpty else { return false }
        return !["deliver", "send", "apply"].contains(ran)
    }
}

struct Funnel: Sendable, Equatable, Identifiable {
    var name: String
    var steps: [String]
    var counts: [Int]
    var id: String { name + steps.joined(separator: ">") }
}

struct AgentWork: Sendable, Equatable {
    var found = 0
    var reproduced = 0
    var fixed = 0
    var closed = 0
    var open = 0
    var last: Date?
    var any: Bool { found + reproduced + fixed + closed + open > 0 }
}

/** A part the app's plan leaves out, in the server's words. */
struct PlanLock: Sendable, Equatable {
    var plan: String?
    var price: String?
    var trialDays: Int?
    var upgradeURL: URL?

    init?(json: JSON, api: APIClient) {
        guard case .object = json else { return nil }
        plan = json["plan"].text(40)
        price = json["price"].text(60)
        let days = json["trial_days"].count
        trialDays = days > 0 ? days : nil
        upgradeURL = api.link(json["upgrade_url"])
    }
}

struct AppStats: Sendable, Equatable {
    var name: String
    var range: StatsRange
    var lastEvent: Date?
    var generated: Date?
    var totals: [String: Double]
    var previous: [String: Double]
    var breakdowns: [String: [KeyCount]]
    var series: [SeriesPoint]
    var recent: [RecentEvent]
    var funnels: [Funnel]
    var agent: AgentWork
    var visitsEntry: [KeyCount]
    var visitsExit: [KeyCount]
    /** visits of one page (the visits table, `visits.bounces`) */
    var bounces: Int
    /** visits in the period from the visits table (`visits.sessions`): what pages per visit and one-page visits divide by */
    var visitSessions: Int
    /** the pages those visits opened (`visits.pages`) */
    var visitPages: Int
    var analyticsLock: PlanLock?
    var problemsLock: PlanLock?
    /**
     * The plan leaves out how to fix each problem (`locked.prompts`, cli.ts lockPrompts): the problems are all here,
     * and the dashboard shows no "Fix:" line and no fix prompt (pages.ts FIXLOCK), so neither does the phone.
     */
    var promptsLock: PlanLock?
    /** past the plan's problems a month: the lists stop at a day, the totals go on (`locked.limit`) */
    var problemsLimit: ProblemsLimit?
    var dashboardURL: URL?
    /** the server's sample app: simulated numbers, never a real site's */
    var demo: Bool
    /**
     * How many problems only the app's recordings show (JavaScript errors, clicks that do nothing), and whether rage
     * clicks are among them (cli.ts recordedCount): in no total and no list here, the dashboard has them.
     */
    var recorded: Int
    var recordedRage: Bool
    /** its page loads stopped before the period began (dashboard.ts silent): not known to be well */
    var silent: Bool
    /** the answer these numbers were read from, without the app's key: what the disk copy keeps (Store.persist) */
    var source: JSON

    init(json j: JSON, api: APIClient) {
        source = j.without("token")
        name = j["name"].text(80) ?? ""
        range = StatsRange(rawValue: j["range"].string ?? "") ?? .week
        lastEvent = j["lastEvent"].date
        generated = j["generated"].date
        totals = Self.numbers(j["totals"])
        previous = Self.numbers(j["previous"])
        var b: [String: [KeyCount]] = [:]
        for (k, v) in j["breakdowns"].fields { b[k] = KeyCount.list(v) }
        breakdowns = b
        var kinds: [String: [String: Int]] = [:]
        for t in j["typeSeries"].items {
            guard let bucket = t["bucket"].string else { continue }
            kinds[bucket] = t["counts"].fields.mapValues(\.count)
        }
        series = j["series"].items.suffix(400).compactMap { x in
            guard let bucket = x["bucket"].text(24) else { return nil }
            return SeriesPoint(bucket: bucket, date: Dates.parse(bucket), pageLoads: x["sessions"].count, found: x["detections"].count, handled: x["acted"].count, possible: x["possible"].count, checks: x["checks"].count, views: x["ix_views"].count, visits: x["ix_sessions"].count, kinds: kinds[bucket] ?? [:])
        }
        recent = j["recent"].items.prefix(50).enumerated().map { i, x in
            RecentEvent(index: i, at: x["t"].date, route: x["route"].text(200) ?? "", kind: x["diagnosis"].text(60) ?? "", confidence: x["confidence"].number, tier: x["kind"].text(20) ?? "", executed: x["executed"].flag || x["executed"].count == 1, ran: x["ran"].text(60))
        }
        funnels = j["funnels"].items.prefix(5).compactMap { f in
            let steps = f["steps"].items.compactMap { $0.text(120) }
            guard !steps.isEmpty else { return nil }
            return Funnel(name: f["name"].text(60) ?? "Funnel", steps: Array(steps.prefix(6)), counts: f["counts"].items.prefix(6).map(\.count))
        }
        let st = j["agent"]["stages"]
        agent = AgentWork(found: st["found"].count, reproduced: st["reproduced"].count, fixed: st["fixed"].count, closed: st["closed"].count, open: st["open"].count, last: j["agent"]["last"].date)
        visitsEntry = KeyCount.list(j["visits"]["entry"], max: 25)
        visitsExit = KeyCount.list(j["visits"]["exit"], max: 25)
        bounces = j["visits"]["bounces"].count
        visitSessions = j["visits"]["sessions"].count
        visitPages = j["visits"]["pages"].count
        analyticsLock = PlanLock(json: j["locked"]["analytics"], api: api)
        problemsLock = PlanLock(json: j["locked"]["problems"], api: api)
        promptsLock = PlanLock(json: j["locked"]["prompts"], api: api)
        problemsLimit = ProblemsLimit(json: j["locked"]["limit"], api: api)
        dashboardURL = api.link(j["dashboard_url"])
        demo = j["demo"].flag || (j["token"].string ?? "").hasPrefix("gc_SAMPLE")
        recorded = j["recorded"].count
        recordedRage = j["recorded_rage"].flag
        silent = j["silent"].flag
    }

    private static func numbers(_ j: JSON) -> [String: Double] {
        j.fields.compactMapValues(\.number)
    }

    func total(_ key: String) -> Int { JSON.whole(totals[key] ?? 0) }
    func before(_ key: String) -> Int? { previous[key].map(JSON.whole) }
    func list(_ key: String) -> [KeyCount] { breakdowns[key] ?? [] }

    /** A breakdown as counts by key, a key sent twice added up (pages.ts map). */
    func counts(_ key: String) -> [String: Int] {
        list(key).reduce(into: [:]) { $0[$1.key, default: 0] += $1.count }
    }

    var pageLoads: Int { total("sessions") }
    /** problems GenClass's model found */
    var found: Int { total("detections") }
    /** of those, the ones it fixed on the visitor's screen */
    var fixedLive: Int { total("interventions") }
    var possible: Int { total("possible") }
    /** measured checks (layout, images, text) that failed */
    var checks: Int { total("checks") }
    var errors: Int { total("errors") }
    /** every problem of the period, the model's and the measured checks' (pages.ts problemsOf): from the totals, never the lists */
    var problems: Int { found + checks }
    var pageViews: Int { total("ix_views") }
    /** rage clicks when there are enough to be one thing to fix and the recordings do not list them already, else 0 (pages.ts rageOf) */
    var rageClicks: Int {
        let n = total("ix_rage")
        return n >= Kinds.rageFew && !recordedRage ? n : 0
    }
    /** nothing arrived in the period from an app that sent page loads before (pages.ts nothingCame) */
    var nothingArrived: Bool { silent && recorded == 0 }
    /** measured checks that do more than look wrong, by the per-kind list (pages.ts verdictOf) */
    var checksFelt: Int {
        list("check_kind").reduce(0) { $0 + (Kinds.impact($1.key) == .cosmetic ? 0 : $1.count) }
    }

    /**
     * The app has never sent anything: no last event and nothing counted (the dashboard shows "Waiting for the first
     * event" and no status, pages.ts render). Verdict says "Waiting for the first page load" for it.
     */
    var waiting: Bool { lastEvent == nil && pageLoads == 0 && problems == 0 && errors == 0 }

    // ------------------------------------------------------------------------------------------------- fixed live

    /** Check fixes still in place when their page loads ended (the dashboard's checkFixed). */
    var checksFixed: Int {
        let o = counts("check_fix")
        return min(checks, max(0, (o["applied"] ?? 0) - (o["undone"] ?? 0)))
    }

    /** Check fixes applied in the period, undone later or not (`check_fix` applied): a line of "What GenClass did". */
    var checkFixesApplied: Int { counts("check_fix")["applied"] ?? 0 }

    /**
     * The "Fixed live" number: the model's applied actions and the check fixes still in place (pages.ts tiles,
     * "Stopped by GenClass"); for the sample, the actions alone, as its dashboard shows it.
     */
    var fixedLiveTotal: Int { demo ? fixedLive : fixedLive + checksFixed }

    /** GenClass ran in guard or heal mode in the period, so it could act (pages.ts: modes guard + heal > 0). */
    var acting: Bool {
        let m = counts("mode")
        return (m["guard"] ?? 0) + (m["heal"] ?? 0) > 0
    }

    /**
     * The line under "Fixed live", the dashboard's own (pages.ts tiles): "Observe mode" when no page load ran in guard
     * or heal mode; else the share of applied actions undone later ("10% undone"); nil when there is nothing to say
     * (nothing applied, or the sample).
     */
    var fixedLiveNote: String? {
        if demo { return nil }
        guard acting else { return "Observe mode" }
        let o = counts("action_outcome")
        // applied = outcomes.applied || T0.interventions || 0
        let applied = (o["applied"] ?? 0) > 0 ? o["applied"]! : fixedLive
        guard applied > 0 else { return nil }
        return "\(Int((100 * Double(o["undone"] ?? 0) / Double(applied)).rounded()))% undone"
    }

    /**
     * What GenClass did on the page, the most first: the model's actions and, as one more line, the measured checks'
     * fixes (key "check_fix", Kinds.action names it), as pages.ts acted() lists them.
     */
    var didOnPage: [KeyCount] {
        var did = list("intervention")
        let fixes = checkFixesApplied
        guard fixes > 0 else { return did }
        did.append(KeyCount(key: "check_fix", count: fixes))
        return did.enumerated().sorted { $0.element.count == $1.element.count ? $0.offset < $1.offset : $0.element.count > $1.element.count }.map(\.element)
    }

    // --------------------------------------------------------------------------------------------------- problems

    /**
     * Every kind of problem in the period, the model's (without "expected") and the measured checks', each with its
     * pages, in the command's order (packages/cli/src/kinds.mjs problemList): what stops visitors, what slows them,
     * what only looks wrong; in each, what is urgent and then the most frequent first. Its first ones are the
     * overview's "To fix"; its length is the number of kinds the dashboard counts.
     */
    var issueKinds: [IssueKind] {
        let byKind = Dictionary(grouping: Issue.list(list("detect_issue").filter { $0.key.contains("\t") }, source: .found), by: \.kind)
        let checksByKind = Dictionary(grouping: Issue.list(list("check_issue").filter { $0.key.contains("\t") }, source: .check), by: \.kind)
        func most(_ pages: [Issue]) -> [Issue] {
            pages.enumerated().sorted { $0.element.count == $1.element.count ? $0.offset < $1.offset : $0.element.count > $1.element.count }.map(\.element)
        }
        var out: [IssueKind] = []
        for k in list("detect_diagnosis") where k.key != "expected" {
            var pages = most(byKind[k.key] ?? [])
            if pages.isEmpty {
                // the latest detections' pages, when the per-page list has none for this kind (pages.ts whereOf)
                var seen: [String: Int] = [:]
                var order: [String] = []
                for r in recent where r.tier == "detect" && r.kind == k.key && !r.route.isEmpty {
                    if seen[r.route] == nil { order.append(r.route) }
                    seen[r.route, default: 0] += 1
                }
                pages = most(order.map { Issue(kind: k.key, route: $0, count: seen[$0] ?? 0, source: .found) })
            }
            out.append(IssueKind(kind: k.key, source: .found, count: k.count, pages: pages))
        }
        for k in list("check_kind") where k.count > 0 {
            out.append(IssueKind(kind: k.key, source: .check, count: k.count, pages: most(checksByKind[k.key] ?? [])))
        }
        // a stable sort, as the page's: between kinds of the same place, the model's first, in the server's order
        return out.enumerated().map { i, k in (k: k, at: [k.impact.rank, Kinds.urgent(k) ? 0 : 1, -k.count, i]) }
            .sorted { $0.at.lexicographicallyPrecedes($1.at) }.map(\.k)
    }

    /** Every problem on a page, the model's and the measured checks', the most frequent first: the Problems part's rows. */
    var issues: [Issue] {
        (Issue.list(list("detect_issue"), source: .found) + Issue.list(list("check_issue"), source: .check))
            .filter { $0.kind != "expected" }
            .sorted { $0.count == $1.count ? $0.id < $1.id : $0.count > $1.count }
    }

    var possibleIssues: [Issue] {
        Issue.list(list("possible_issue"), source: .possible).sorted { $0.count == $1.count ? $0.id < $1.id : $0.count > $1.count }
    }

    /** The part of a total that came without a page, when the server says how many came with one (dashboard.ts *WithPage). */
    private func withoutPage(_ all: Int, _ withPage: String) -> Int {
        guard let w = totals[withPage] else { return 0 }
        return max(0, all - JSON.whole(w))
    }

    /** problems the model found that came without a page: in the totals, on no page's row */
    var foundWithoutPage: Int { withoutPage(found, "detectionsWithPage") }
    /** measured checks that came without a page */
    var checksWithoutPage: Int { withoutPage(checks, "checksWithPage") }
    /** possible issues that came without a page */
    var possibleWithoutPage: Int { withoutPage(possible, "possibleWithPage") }

    /**
     * The dashboard's line under the pages (pages.ts pages()): "3 problems arrived without a page. 2 measured checks
     * arrived without a page.", or nil when every one came with its page. Possible issues are named only when the
     * period has some on a page, as there.
     */
    var withoutPageNote: String? {
        var notes: [String] = []
        if foundWithoutPage > 0 { notes.append(Format.plural(foundWithoutPage, "problem", "problems") + " arrived without a page.") }
        if !possibleIssues.isEmpty, possibleWithoutPage > 0 { notes.append(Format.plural(possibleWithoutPage, "possible issue", "possible issues") + " arrived without a page.") }
        if checksWithoutPage > 0 { notes.append(Format.plural(checksWithoutPage, "measured check", "measured checks") + " arrived without a page.") }
        return notes.isEmpty ? nil : notes.joined(separator: " ")
    }

    // ----------------------------------------------------------------------------------------------------- visits

    /**
     * Visits in the period: the visits table's count, else the page-view visits (pages.ts visits(): V.sessions ||
     * T0.ix_sessions). Zero with page views means the app's runtime sends no visits (`visitsNeedNewestRuntime`).
     */
    var visits: Int { visitSessions > 0 ? visitSessions : total("ix_sessions") }

    /** Visitor analytics are on and something came (pages.ts visits(): page views, or a click). */
    var analyticsOn: Bool { analyticsLock == nil && (pageViews > 0 || !list("ix_click").isEmpty) }

    /** Page views came but no visits: the dashboard says "Visits need the newest @genclass/runtime" instead of zeros. */
    var visitsNeedNewestRuntime: Bool { analyticsOn && visits == 0 }

    /** "2.6", "3": pages per visit, one decimal, from the visits table (pages.ts: round(10 * V.pages / V.sessions) / 10); nil without visits. */
    var pagesPerVisit: String? {
        guard visitSessions > 0 else { return nil }
        let v = (10 * Double(visitPages) / Double(visitSessions)).rounded() / 10
        return v == v.rounded() ? String(Int(v)) : String(format: "%.1f", v)
    }

    /** "41%": visits that left after one page (pages.ts: share(V.bounces, V.sessions)); nil without visits. */
    var onePageVisits: String? {
        visitSessions > 0 ? Format.percent(bounces, of: visitSessions) : nil
    }
}

// --------------------------------------------------------------------------------------------------- the account

/**
 * The plan of a paying team the account has a seat in, as GET /api/cli/account sends it (`team_plan`, cli.ts
 * teamPlanJson) and the genclass command reads it (packages/cli/src/api.mjs teamPlanOf). The seat is one the team's
 * owner pays for, so the member never reads as Free.
 */
struct TeamPlan: Sendable, Equatable {
    var id: String
    var name: String
    /** "paid", "comp" (GenClass's grant for the team) or "open"; nil when the server says none of them */
    var source: String?
    /** whose team: the owner's email or "@login"; nil when the server does not say */
    var owner: String?
    /** the apps the plan covers for the team; nil: no limit */
    var apps: Int?
    /** the apps the team has; nil when the server does not say */
    var usedApps: Int?
    var historyDays: Int?

    init?(json t: JSON) {
        guard case .object = t, let id = t["id"].text(40) else { return nil }
        self.id = id
        name = t["name"].text(40) ?? id
        source = t["source"].string.flatMap { ["paid", "comp", "open"].contains($0) ? $0 : nil }
        owner = t["owner"].text(120)
        apps = t["apps"].countOrNil
        // only a whole number that is not negative, as the command reads it
        usedApps = t["used_apps"].number.flatMap { $0 >= 0 && $0 == $0.rounded() ? JSON.whole($0) : nil }
        historyDays = t["history_days"].countOrNil
    }

    /** "On ana@example.com's team", or "On your team" when the server names no owner (manage.mjs). */
    var teamLine: String { owner.map { "On \($0)'s team" } ?? "On your team" }

    /** "2 of 3", "2, no limit": the team's apps as the command writes them (manage.mjs "Team apps"). */
    var appsLine: String {
        guard let apps else { return usedApps.map { "\(Format.number($0)), no limit" } ?? "No limit" }
        return usedApps.map { "\(Format.number($0)) of \(Format.number(apps))" } ?? Format.number(apps)
    }
}

struct AccountDetail: Sendable, Equatable {
    /** the account's own plan's id (`plan.id`); nil from a server that sends none */
    var planID: String?
    /** the account's own plan: what it pays for, Free when it pays for nothing (see `workingTeamPlan`) */
    var planName: String
    var planPrice: String?
    var planSummary: String?
    var access: String?
    var appsLimit: Int?
    var appsUsed: Int
    var historyDays: Int?
    var seats: Int?
    var seatsUsed: Int
    var subscriptionStatus: String?
    var periodEnd: Date?
    var cancels: Bool
    var members: [String]
    var billingURL: URL?
    /** the plan of a paying team the account has a seat in, when the server sends one (`team_plan`) */
    var teamPlan: TeamPlan?

    /**
     * The plan the account works under when it is its team's and not its own (manage.mjs: team_plan whose id differs
     * from plan.id). When set, the account's plan is this one: its name, "On <owner>'s team", the team's apps and
     * history; the account's own Free, apps and seats are not its plan.
     */
    var workingTeamPlan: TeamPlan? {
        guard let teamPlan, teamPlan.id != planID else { return nil }
        return teamPlan
    }

    init(json j: JSON, api: APIClient) {
        planID = j["plan"]["id"].text(40)
        planName = j["plan"]["name"].text(40) ?? "Free"
        planPrice = j["plan"]["price"].text(60)
        planSummary = j["plan"]["summary"].text(200)
        access = j["access"].text(20)
        appsLimit = j["limits"]["apps"].countOrNil
        appsUsed = j["used"]["apps"].count
        historyDays = j["limits"]["history_days"].countOrNil
        seats = j["team"]["seats"].countOrNil
        seatsUsed = j["team"]["used"].count
        subscriptionStatus = j["subscription"]["status"].text(30)
        periodEnd = j["subscription"]["current_period_end"].date
        cancels = j["subscription"]["cancel_at_period_end"].flag
        members = j["team"]["members"].items.prefix(200).map { m in
            m["email"].text(120) ?? m["github_login"].text(60).map { "@\($0)" } ?? "a GenClass account"
        }
        billingURL = api.link(j["billing_url"])
        teamPlan = TeamPlan(json: j["team_plan"])
    }
}

// --------------------------------------------------------------------------------------- visits (Live Watch)

struct VisitProblem: Sendable, Equatable, Identifiable {
    var kind: String
    var what: String
    var count: Int
    var route: String?
    var id: String { "\(kind)|\(what)|\(route ?? "")" }

    init?(json p: JSON) {
        guard let k = p["kind"].string, ["error", "finding", "rage"].contains(k) else { return nil }
        kind = k
        what = p["what"].text(300) ?? ""
        count = p["count"].count
        route = p["route"].text(200)
    }

    /** One line: what it was, or its kind when the recording does not say. */
    var line: String {
        if !what.isEmpty { return what }
        return kind == "rage" ? "Rage clicks" : kind == "error" ? "A JavaScript error" : "A GenClass finding"
    }
}

struct Visit: Sendable, Equatable, Identifiable {
    var rec: String
    var started: Date?
    var lastAt: Date?
    var device: String?
    var country: String?
    var city: String?
    var entry: String?
    var durationMs: Int
    var pages: Int
    var clicks: Int
    var flags: Int
    var problems: [VisitProblem]?
    var ended: Bool
    var id: String { rec }

    init?(json r: JSON) {
        guard let rec = r["rec"].string, rec.range(of: "^[0-9a-f]{16}$", options: .regularExpression) != nil else { return nil }
        self.rec = rec
        started = r["started"].date
        lastAt = r["last_at"].date
        device = r["device"].string.flatMap { ["desktop", "mobile", "tablet"].contains($0) ? $0 : nil }
        country = r["country"].string.flatMap { $0.range(of: "^[A-Z]{2}$", options: .regularExpression) != nil ? $0 : nil }
        city = r["city"].text(64)
        entry = r["entry"].text(200)
        durationMs = r["dur_ms"].count
        pages = r["pages"].count
        clicks = r["clicks"].count
        flags = r["flags"].count
        if case .array = r["problems"] { problems = r["problems"].items.prefix(6).compactMap(VisitProblem.init(json:)) }
        ended = r["ended"].flag || r["ended"].count == 1
    }

    /** "Toronto, CA", "CA", or nil when the recording has no place. */
    var place: String? {
        switch (city, country) {
        case let (c?, k?): return "\(c), \(k)"
        case let (nil, k?): return Place.name(k)
        case let (c?, nil): return c
        default: return nil
        }
    }
}

struct VisitList: Sendable, Equatable {
    var visits: [Visit]
    /** the recordings of visitors on the site right now; nil when the app's plan has no Live Watch */
    var live: [String]?
    var planName: String?
    var limit: Int?
    var used: Int
    var upgradePlan: String?
    var upgradeURL: URL?
    var dashboardURL: URL?

    init(json j: JSON, api: APIClient) {
        visits = j["recordings"].items.prefix(200).compactMap(Visit.init(json:))
        if case .array = j["live"] { live = j["live"].items.compactMap(\.string) }
        planName = j["plan"]["name"].text(40)
        limit = j["plan"]["limit"].countOrNil
        used = j["plan"]["used"].count
        upgradePlan = j["upgrade"]["plan"].text(40)
        upgradeURL = api.link(j["upgrade"]["url"])
        dashboardURL = api.link(j["dashboard_url"])
    }

    var liveVisits: [Visit] {
        guard let live else { return [] }
        let on = Set(live)
        return visits.filter { on.contains($0.rec) }
    }
}

struct StoryPage: Sendable, Equatable, Identifiable {
    var index: Int
    var atMs: Int
    var stayedMs: Int
    var route: String
    var device: String
    var clicks: Int
    var rage: Int
    var dead: Int
    var errors: Int
    var findings: Int
    var fcp: Int?
    var lcp: Int?
    var id: Int { index }
}

struct StoryStep: Sendable, Equatable, Identifiable {
    var index: Int
    var atMs: Int
    /** open, go, click, type, pick, scroll, resize, rage, error, finding, away, back, leave */
    var kind: String
    var text: String
    var id: Int { index }

    var isProblem: Bool { ["rage", "error", "finding"].contains(kind) }
}

struct VisitStory: Sendable, Equatable {
    var visit: Visit?
    var lengthMs: Int
    var pages: [StoryPage]
    var steps: [StoryStep]
    var problems: [VisitProblem]
    var cut: Bool
    var error: String?
    var dashboardURL: URL?

    init(json j: JSON, api: APIClient) {
        visit = Visit(json: j["recording"])
        let s = j["story"]
        lengthMs = s["ms"].count
        pages = s["pages"].items.prefix(80).map { p in
            StoryPage(index: p["i"].count, atMs: p["t"].count, stayedMs: p["ms"].count, route: p["route"].text(200) ?? "/", device: p["dev"].text(20) ?? "", clicks: p["clicks"].count, rage: p["rage"].count, dead: p["dead"].count, errors: p["errors"].count, findings: p["findings"].count, fcp: p["fcp"].countOrNil, lcp: p["lcp"].countOrNil)
        }
        steps = s["steps"].items.prefix(400).enumerated().map { i, st in
            StoryStep(index: i, atMs: st["t"].count, kind: st["k"].text(20) ?? "", text: st["s"].text(300) ?? "")
        }
        problems = s["problems"].items.prefix(80).compactMap { p in
            // a story names a problem's kind `k` and its words `s`; the visit list names them `kind` and `what`
            VisitProblem(json: .object(["kind": p["k"], "what": p["s"], "count": p["n"], "route": p["r"]]))
        }
        cut = s["cut"].count == 1
        error = j["error"].text(200)
        dashboardURL = api.link(j["dashboard_url"])
    }
}

// --------------------------------------------------------------------------------------------------- the heatmap

struct PaintMetric: Sendable, Equatable {
    var p75: Int
    var samples: Int
    /** "good", "needs-improvement" or "poor" */
    var rating: String?

    init?(json m: JSON) {
        guard m["p75"].number != nil else { return nil }
        p75 = m["p75"].count
        samples = m["n"].count
        rating = m["rating"].string.flatMap { ["good", "needs-improvement", "poor"].contains($0) ? $0 : nil }
    }
}

struct HeatPage: Sendable, Equatable, Identifiable {
    var route: String
    var visits: Int
    var views: Int
    var clicks: Int
    var rage: Int
    var dead: Int
    var stayMs: Int
    var fcp: PaintMetric?
    var lcp: PaintMetric?
    var ttfb: PaintMetric?
    var id: String { route }
}

struct HeatFinding: Sendable, Equatable, Identifiable {
    var index: Int
    var route: String?
    var poor: Bool
    var title: String
    var detail: [String]
    var id: Int { index }

    /** The title without the page it starts with ("/checkout: Payment failed" is "Payment failed"), for a screen that names the page under it. */
    var shortTitle: String {
        guard let route, title.hasPrefix(route + ": "), title.count > route.count + 2 else { return title }
        return String(title.dropFirst(route.count + 2))
    }
}

struct Heat: Sendable, Equatable {
    var days: Int
    var visitsTotal: Int
    var visitsRead: Int
    /**
     * Visits this answer could not read in time, so not in its numbers yet (watch-heat.ts readVisits `pending`), and
     * visits in them from an older story (`behind`). The dashboard asks again while either is above zero (heat-ui.ts
     * readMore); so does the Speed part.
     */
    var pending: Int
    var behind: Int
    var pages: [HeatPage]
    var findings: [HeatFinding]
    var problems: [VisitProblem]
    var dashboardURL: URL?

    init(json j: JSON, api: APIClient) {
        days = [1, 7, 30].contains(j["days"].count) ? j["days"].count : 7
        visitsTotal = j["visits"]["total"].count
        visitsRead = j["visits"]["read"].count
        pending = j["visits"]["pending"].count
        behind = j["visits"]["behind"].count
        pages = j["pages"].items.prefix(200).compactMap { x in
            guard let route = x["route"].text(200) else { return nil }
            return HeatPage(route: route, visits: x["visits"].count, views: x["views"].count, clicks: x["clicks"].count, rage: x["rage"].count, dead: x["dead"].count, stayMs: x["stay_ms"].count, fcp: PaintMetric(json: x["fcp"]), lcp: PaintMetric(json: x["lcp"]), ttfb: PaintMetric(json: x["ttfb"]))
        }
        findings = j["findings"].items.prefix(50).enumerated().compactMap { i, f in
            guard let title = f["title"].text(300) else { return nil }
            return HeatFinding(index: i, route: f["route"].text(200), poor: f["severity"].string == "poor", title: title, detail: f["detail"].items.prefix(8).compactMap { $0.text(600) })
        }
        problems = j["problems"].items.prefix(50).compactMap(VisitProblem.init(json:))
        dashboardURL = api.link(j["dashboard_url"])
    }
}

// ----------------------------------------------------------------------------------------------------- questions

struct AskAnswer: Sendable, Equatable {
    var answer: String?
    /** why there is no answer: "no-model", "limit" or "failed" */
    var why: String?
    var remainingToday: Int?
    var upgradeURL: URL?

    init(json j: JSON, api: APIClient) {
        answer = j["answer"].string.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : String($0.prefix(3000)) }
        why = j["why"].string.flatMap { ["no-model", "limit", "failed"].contains($0) ? $0 : nil }
        remainingToday = j["remaining_today"].countOrNil
        upgradeURL = api.link(j["upgrade_url"])
    }
}

enum Place {
    /** A country's name in the phone's language, from its two-letter code. */
    static func name(_ code: String) -> String {
        Locale.current.localizedString(forRegionCode: code) ?? code
    }

    /** A country's flag from its two-letter code. */
    static func flag(_ code: String) -> String {
        let base: UInt32 = 127_397
        return String(String.UnicodeScalarView(code.uppercased().unicodeScalars.compactMap { UnicodeScalar(base + $0.value) }))
    }
}
