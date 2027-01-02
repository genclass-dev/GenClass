// The app's calls to genclass.dev: the device sign-in (RFC 8628) and the routes the `genclass` command reads
// (telemetry-worker/src/auth.ts and src/cli.ts). The app is a client of that API and nothing more: it holds no rule
// about plans or limits of its own, it shows what the server answers.
//
// Invariants:
// - Every call goes to the one host this client was made for, with that host's session as a bearer token. A redirect
//   is refused, so the token never follows one to another host.
// - No cookies, no cache on disk of its own, no credentials storage: an ephemeral URLSession.
// - A link the server sends (a dashboard, a plan page) is kept only when it is on this host.
// - Nothing here touches the main actor; every type is Sendable.
// - A request its caller cancelled is an APIError of kind `.cancelled`, never `.network`: nobody stores or shows it
//   (`APIError.of` gives nil for it).
// - A 404 from a route that reads one app or one visit (cli.ts app, ask, watch; watch.ts storyAnswer) is `.gone`: the
//   server knows the route and the thing is not in the account any more. `.missing` is kept for a route this server
//   does not have (a 404 from a route without a resource, or one whose body is not the collector's JSON).
// - A plan's lock is `.locked` as the server sends it (auth.ts lockedJson, cli.ts needs_pro and ask, watch.ts): its
//   sentence without the address (`line`), the address on this host (`upgradeURL`), the plan, price and free days when
//   sent, and `appPastPlan` for an app past the apps its account's plan covers (402 with `needs_plan`).

import Foundation

struct APIError: Error, Sendable, Equatable {
    enum Kind: Sendable, Equatable {
        /** no answer: offline, a timeout */
        case network
        /** the session is gone (signed out, revoked, expired) */
        case signedOut
        /** this sign-in is from before the server offered this; one more sign-in is needed */
        case reauth
        /** the app's plan leaves this part out, or the app is past the apps its plan covers (402, `locked`, `needs_pro`) */
        case locked
        case rateLimited
        /** this server has no such route */
        case missing
        /** the app or the visit asked for is not in the account any more (deleted, moved, a seat that ended, a recording past its days) */
        case gone
        /** the caller stopped waiting (the screen went away): never stored, never shown */
        case cancelled
        case server
    }

    let kind: Kind
    let status: Int
    let message: String
    var upgradeURL: URL? = nil
    var plan: String? = nil
    /** the free days the plan that has this starts with, when the server says (lockedJson, watch.ts, ask) */
    var trialDays: Int? = nil
    /**
     * The app itself is past the apps its account's plan covers (auth.ts lockedJson: 402 with `needs_plan`, "Free
     * covers one app, your oldest, and this one is past it"): every part of it is locked, not only the one asked for,
     * and `upgradeURL` is the app's own plan page. Trying again cannot help.
     */
    var appPastPlan: Bool = false
    /** the plan's price in the server's words ("US$25 a month"), when it sent one (ask's lock, needs_pro) */
    var price: String? = nil

    /** One line a person can read. Empty for `.cancelled`, which is never shown. */
    var line: String {
        switch kind {
        case .network: return "No connection to GenClass. Check your network and pull to refresh."
        case .signedOut: return "You are signed out. Sign in again to continue."
        case .reauth: return "This sign-in is from before the app could show this. Sign out and sign in once more."
        case .locked: return message.isEmpty ? "Your plan does not include this." : Self.plainWords(message)
        case .rateLimited: return "Too many requests right now. Try again in a minute."
        case .missing: return "This GenClass server does not offer this yet."
        case .gone: return "This app or visit is no longer in your account."
        case .cancelled: return ""
        case .server: return message.isEmpty ? "GenClass answered with an error (\(status))." : message
        }
    }

    /** Trying again can give another answer (offline, a server error, too many requests); the rest stay as they are. */
    var isFinal: Bool {
        switch kind {
        case .network, .rateLimited, .server, .cancelled: return false
        case .signedOut, .reauth, .locked, .missing, .gone: return true
        }
    }

    /**
     * The error to store or show for anything a call threw, or nil when the call was cancelled (the screen that asked
     * went away): an APIError as it is, CancellationError and URLError.cancelled as nothing, another URLError as no
     * connection, anything else as a server error. Every place that catches an error goes through this.
     */
    static func of(_ error: Error) -> APIError? {
        if let e = error as? APIError { return e.kind == .cancelled ? nil : e }
        if error is CancellationError { return nil }
        if let u = error as? URLError { return u.code == .cancelled ? nil : APIError(kind: .network, status: 0, message: "") }
        return APIError(kind: .server, status: 0, message: "")
    }

    /**
     * A plan message from the server as a line on a phone: without the address it ends on (the button opens that),
     * starting with a capital and ending with a full stop. "the genclass command comes with Solo Dev, 7 days free:
     * https://..." is "The genclass command comes with Solo Dev, 7 days free."
     */
    static func plainWords(_ s: String) -> String {
        var t = s
        for cut in ["; see ", "; start it at ", ": http", " at http", " http"] {
            if let r = t.range(of: cut) { t = String(t[..<r.lowerBound]) }
        }
        t = t.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: ";:,")))
        guard let first = t.first else { return "Your plan does not include this." }
        t = first.uppercased() + t.dropFirst()
        return t.hasSuffix(".") || t.hasSuffix("?") || t.hasSuffix("!") ? t : t + "."
    }
}

/** An answer to a request, whatever its status. `status` 0: no answer at all; `cancelled`: its caller stopped waiting. */
struct APIAnswer: Sendable {
    let status: Int
    let json: JSON
    var cancelled = false
    var ok: Bool { (200..<300).contains(status) }
}

struct APIClient: Sendable {
    let host: URL
    let token: String?

    static let production = URL(string: "https://genclass.dev")!
    static let userAgent: String = {
        let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        return "GenClass-iOS/\(v)"
    }()

    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.waitsForConnectivity = false
        return URLSession(configuration: c, delegate: NoRedirects(), delegateQueue: nil)
    }()

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? {
            nil
        }
    }

    // ------------------------------------------------------------------------------------------------ requests

    /** One JSON request. Never throws: `status` 0 is a network failure. */
    func raw(_ method: String = "GET", _ path: String, query: [(String, String)] = [], body: JSON? = nil, timeout: TimeInterval = 15, auth: Bool = true) async -> APIAnswer {
        guard var parts = URLComponents(url: host, resolvingAgainstBaseURL: false) else { return APIAnswer(status: 0, json: .null) }
        parts.path = path
        if !query.isEmpty { parts.queryItems = query.map { URLQueryItem(name: $0.0, value: $0.1) } }
        guard let url = parts.url else { return APIAnswer(status: 0, json: .null) }
        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "accept")
        req.setValue(Self.userAgent, forHTTPHeaderField: "user-agent")
        if auth, let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "authorization") }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "content-type")
            req.httpBody = body.data
        }
        do {
            let (data, res) = try await Self.session.data(for: req)
            let status = (res as? HTTPURLResponse)?.statusCode ?? 0
            return APIAnswer(status: status, json: JSON(data: data))
        } catch {
            // URLSession throws URLError.cancelled when the task that awaits it is cancelled: not a lost connection
            let stopped = Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled
            return APIAnswer(status: 0, json: .null, cancelled: stopped)
        }
    }

    /** A request whose answer must be a success; anything else is an APIError that says why. */
    func call(_ method: String = "GET", _ path: String, query: [(String, String)] = [], body: JSON? = nil, timeout: TimeInterval = 15, auth: Bool = true) async throws -> JSON {
        let r = await raw(method, path, query: query, body: body, timeout: timeout, auth: auth)
        if r.ok { return r.json }
        throw failure(r, path: path)
    }

    /**
     * The routes that read one thing of the account: an app (cli.ts app, ask, watch: readableProject) or a visit
     * (watch.ts storyAnswer). Their 404 `{"error":"not found"}` means the thing is gone, not the route.
     */
    static let resourceRoutes: Set<String> = ["/api/cli/app", "/api/cli/ask", "/api/cli/watch", "/api/cli/watch/story", "/api/cli/watch/heat"]

    /** Why a request did not succeed, from its status and the collector's JSON (`error`, `reauth`, `locked`, ...). */
    func failure(_ r: APIAnswer, path: String) -> APIError {
        if r.cancelled { return APIError(kind: .cancelled, status: 0, message: "") }
        let said = r.json["error"].text(300) ?? ""
        let upgrade = link(r.json["upgrade_url"])
        switch r.status {
        case 0: return APIError(kind: .network, status: 0, message: "")
        case 401: return APIError(kind: .signedOut, status: 401, message: "")
        case 429: return APIError(kind: .rateLimited, status: 429, message: "")
        default: break
        }
        if r.json["reauth"].flag { return APIError(kind: .reauth, status: r.status, message: said) }
        // 402 is always the plan's: lockedJson (an app past the apps its plan covers, a plan without the dashboard), the
        // command's needs_pro, watch.ts's Live Watch (auth.ts 2471, cli.ts 559, watch.ts 581)
        if r.status == 402 || r.json["locked"].flag || r.json["needs_pro"].flag || upgrade != nil {
            let days = r.json["trial_days"].count
            return APIError(kind: .locked, status: r.status, message: said, upgradeURL: upgrade ?? link(r.json["checkout_url"]), plan: r.json["plan"].text(40), trialDays: days > 0 ? days : nil,
                            appPastPlan: r.status == 402 && r.json["needs_plan"].flag, price: r.json["price"].text(60))
        }
        if r.status == 404 {
            // the collector's own JSON for a resource it looked for and did not find (cli.ts 253, 496; watch.ts 606)
            if Self.resourceRoutes.contains(path), said == "not found" { return APIError(kind: .gone, status: 404, message: "") }
            if said.isEmpty || said == "not found" { return APIError(kind: .missing, status: 404, message: "") }
        }
        return APIError(kind: .server, status: r.status, message: said)
    }

    /** A link the server sent, kept only when it is on this client's own host. */
    func link(_ v: JSON) -> URL? {
        guard let s = v.string, let u = URL(string: s), let a = u.scheme, let b = u.host else { return nil }
        guard a == host.scheme, b == host.host, u.port == host.port else { return nil }
        return u
    }

    // ------------------------------------------------------------------------------------------------- sign-in

    struct DeviceCode: Sendable, Equatable {
        let deviceCode: String
        let userCode: String
        let verification: URL
        let interval: TimeInterval
        let expires: Date
    }

    enum DeviceAnswer: Sendable {
        case approved(token: String, account: Account)
        case pending
        case slowDown(TimeInterval)
        case denied
        case expired
        case failed(String)
    }

    /** What the approval page shows for this app. */
    static var clientName: String {
        let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
        return "GenClass for iPhone \(v)"
    }

    func deviceCode() async throws -> DeviceCode {
        let j = try await call("POST", "/api/device/code", body: .object(["client_name": .string(Self.clientName)]), auth: false)
        guard let device = j["device_code"].string, !device.isEmpty,
              let user = j["user_code"].string, user.range(of: "^[A-Z0-9]{4}-[A-Z0-9]{4}$", options: .regularExpression) != nil,
              let page = link(j["verification_uri"])
        else { throw APIError(kind: .server, status: 200, message: "The server's answer had no sign-in code.") }
        let whole = link(j["verification_uri_complete"]) ?? {
            var c = URLComponents(url: page, resolvingAgainstBaseURL: false)
            c?.queryItems = [URLQueryItem(name: "code", value: user)]
            return c?.url ?? page
        }()
        let life = j["expires_in"].number ?? 600
        return DeviceCode(deviceCode: device, userCode: user, verification: whole, interval: max(1, j["interval"].number ?? 5), expires: Date().addingTimeInterval(life))
    }

    func deviceToken(_ code: DeviceCode) async -> DeviceAnswer {
        let r = await raw("POST", "/api/device/token", body: .object(["device_code": .string(code.deviceCode)]), auth: false)
        if r.ok {
            guard let token = r.json["access_token"].string, token.range(of: "^gcs_[A-Za-z0-9_-]{16,200}$", options: .regularExpression) != nil else {
                return .failed("The server's answer had no session.")
            }
            return .approved(token: token, account: Account(json: r.json["account"]))
        }
        if r.status == 0 { return .pending } // offline for a moment: the next poll says
        let told = r.json["interval"].number
        if r.status == 429 { return .slowDown(told ?? 0) }
        switch r.json["error"].string {
        case "authorization_pending": return .pending
        case "slow_down": return .slowDown(told ?? 0)
        case "access_denied": return .denied
        case "expired_token": return .expired
        default: return .failed(r.json["error_description"].text(200) ?? r.json["error"].text(200) ?? "The server answered \(r.status).")
        }
    }

    /** Ends this session on the server. A session that is already gone counts as done. */
    func signOut() async {
        _ = await raw("DELETE", "/api/account/sessions/current", timeout: 8)
    }

    // -------------------------------------------------------------------------------------------------- reading

    func overview() async throws -> Overview {
        Overview(json: try await call("GET", "/api/cli/overview"), api: self)
    }

    func stats(app id: String, range: StatsRange) async throws -> AppStats {
        AppStats(json: try await call("GET", "/api/cli/app", query: [("id", id), ("range", range.rawValue)]), api: self)
    }

    /** genclass.dev's public sample dashboard (simulated data), which needs no account. */
    func sample(range: StatsRange) async throws -> AppStats {
        AppStats(json: try await call("GET", "/api/projects/sample", query: [("range", range.rawValue)], auth: false), api: self)
    }

    func account() async throws -> AccountDetail {
        AccountDetail(json: try await call("GET", "/api/cli/account"), api: self)
    }

    func visits(app id: String) async throws -> VisitList {
        VisitList(json: try await call("GET", "/api/cli/watch", query: [("id", id)], timeout: 30), api: self)
    }

    func story(app id: String, rec: String) async throws -> VisitStory {
        VisitStory(json: try await call("GET", "/api/cli/watch/story", query: [("id", id), ("rec", rec)], timeout: 60), api: self)
    }

    func heat(app id: String, days: Int = 7) async throws -> Heat {
        Heat(json: try await call("GET", "/api/cli/watch/heat", query: [("id", id), ("days", String(days))], timeout: 60), api: self)
    }

    /** A question about one app, answered by genclass.dev's model from that app's numbers. */
    func ask(app id: String, range: StatsRange, question: String, history: [(q: String, a: String)]) async throws -> AskAnswer {
        let turns: [JSON] = history.suffix(3).map { .object(["q": .string($0.q), "a": .string($0.a)]) }
        let body: JSON = .object(["id": .string(id), "range": .string(range.rawValue), "question": .string(question), "history": .array(turns)])
        return AskAnswer(json: try await call("POST", "/api/cli/ask", body: body, timeout: 60), api: self)
    }
}
