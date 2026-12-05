// Who is using the app: signed out, signed in to a GenClass account, or looking at genclass.dev's sample app.
// The sign-in is the device flow the `genclass` command uses (RFC 8628, telemetry-worker/src/auth.ts): the app asks
// for a code, the person signs in and approves it on genclass.dev in the system's sign-in sheet (Google, GitHub, an
// email and a password, a passkey: whatever the site offers), and the app receives a session for that account.
//
// Invariants:
// - The app never sees a password, a passkey or a Google or GitHub token: those stay between the person and
//   genclass.dev in the system's sheet.
// - The session is kept in the Keychain only (Keychain.swift) and is used only for the host it was made for.
// - Signing out ends the session on the server and removes it from the phone.

import AuthenticationServices
import Foundation
import Observation
import UIKit

struct Credentials: Sendable, Equatable, Codable {
    var host: URL
    var token: String
    var account: Account
}

@MainActor
@Observable
final class Session {
    enum State: Equatable {
        case signedOut
        case signedIn(Credentials)
        /** genclass.dev's public sample app: simulated data, no account */
        case sample
    }

    enum SignIn: Equatable {
        case idle
        case starting
        /** the code is shown and the sheet is open: waiting for the approval on genclass.dev */
        case waiting(code: String)
        case failed(String)
    }

    private(set) var state: State
    private(set) var signIn: SignIn = .idle
    let host: URL

    private var task: Task<Void, Never>?
    private var web: ASWebAuthenticationSession?
    private let anchor = Anchor()

    init() {
        host = Self.configuredHost()
        if let data = Keychain.read(), let c = try? JSONDecoder().decode(Credentials.self, from: data), c.host == host {
            state = .signedIn(c)
        } else {
            state = .signedOut
        }
    }

    /**
     * genclass.dev, or in a debug build the collector named by the launch argument `-GCHost http://localhost:8787`
     * (a local `wrangler dev`, see apps/ios/README.md). A release build always talks to genclass.dev.
     */
    private static func configuredHost() -> URL {
        #if DEBUG
        if let s = UserDefaults.standard.string(forKey: "GCHost"), let u = URL(string: s), u.scheme == "http" || u.scheme == "https", u.host != nil {
            return u
        }
        #endif
        return APIClient.production
    }

    var api: APIClient {
        if case .signedIn(let c) = state { return APIClient(host: c.host, token: c.token) }
        return APIClient(host: host, token: nil)
    }

    /** The site the person approves on and opens, as words: "genclass.dev", or a local collector's host and port in a debug build. */
    var siteName: String {
        guard host != APIClient.production, let h = host.host else { return "genclass.dev" }
        return host.port.map { "\(h):\($0)" } ?? h
    }

    var account: Account? {
        if case .signedIn(let c) = state { return c.account }
        return nil
    }

    var isSample: Bool { state == .sample }

    // ------------------------------------------------------------------------------------------------- sign-in

    func startSignIn() {
        cancelSignIn()
        signIn = .starting
        let api = APIClient(host: host, token: nil)
        task = Task { [weak self] in
            do {
                let code = try await api.deviceCode()
                guard let self, !Task.isCancelled else { return }
                self.signIn = .waiting(code: code.userCode)
                self.open(code.verification)
                await self.poll(code, api: api)
            } catch {
                guard let self, !Task.isCancelled else { return }
                self.signIn = .failed((error as? APIError)?.line ?? "The sign-in could not start. Try again.")
            }
        }
    }

    /** Opens the approval page again while a sign-in waits (the sheet was closed before approving). */
    func reopen() {
        guard case .waiting(let code) = signIn, var c = URLComponents(url: host, resolvingAgainstBaseURL: false) else { return }
        c.path = "/login/device"
        c.queryItems = [URLQueryItem(name: "code", value: code)]
        if let u = c.url { open(u) }
    }

    func cancelSignIn() {
        task?.cancel()
        task = nil
        web?.cancel()
        web = nil
        signIn = .idle
    }

    func useSample() {
        cancelSignIn()
        state = .sample
    }

    func leaveSample() {
        if state == .sample { state = .signedOut }
    }

    private func open(_ url: URL) {
        web?.cancel()
        // The sheet shares Safari's cookies, so someone already signed in to genclass.dev there only has to approve.
        // No callback is expected: the app learns of the approval by polling, then closes the sheet itself.
        let s = ASWebAuthenticationSession(url: url, callbackURLScheme: "genclass") { _, _ in }
        s.presentationContextProvider = anchor
        s.prefersEphemeralWebBrowserSession = false
        web = s
        s.start()
    }

    private func poll(_ code: APIClient.DeviceCode, api: APIClient) async {
        var interval = code.interval
        while !Task.isCancelled, Date() < code.expires {
            try? await Task.sleep(for: .seconds(interval))
            if Task.isCancelled { return }
            switch await api.deviceToken(code) {
            case .approved(let token, let account):
                let c = Credentials(host: host, token: token, account: account)
                if let data = try? JSONEncoder().encode(c) { Keychain.write(data) }
                web?.cancel()
                web = nil
                signIn = .idle
                state = .signedIn(c)
                return
            case .pending:
                continue
            case .slowDown(let told):
                interval = min(60, max(interval + 5, told))
            case .denied:
                finish("The sign-in was denied on genclass.dev.")
                return
            case .expired:
                finish("The sign-in code expired. Start again.")
                return
            case .failed(let why):
                finish(why)
                return
            }
        }
        if !Task.isCancelled { finish("The sign-in code expired. Start again.") }
    }

    private func finish(_ message: String) {
        web?.cancel()
        web = nil
        signIn = .failed(message)
    }

    // ------------------------------------------------------------------------------------------------ sign-out

    func signOut() {
        if case .signedIn(let c) = state {
            let api = APIClient(host: c.host, token: c.token)
            Task { await api.signOut() }
        }
        Keychain.clear()
        DiskCache.clear()
        state = .signedOut
    }

    /** The server said the session is gone (revoked on the account page, or expired). */
    func sessionEnded() {
        guard case .signedIn = state else { return }
        Keychain.clear()
        DiskCache.clear()
        state = .signedOut
        signIn = .failed("Your sign-in ended. Sign in again.")
    }

    private final class Anchor: NSObject, ASWebAuthenticationPresentationContextProviding {
        func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
            MainActor.assumeIsolated {
                let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                return scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? scenes.first.map { UIWindow(windowScene: $0) } ?? ASPresentationAnchor()
            }
        }
    }
}
