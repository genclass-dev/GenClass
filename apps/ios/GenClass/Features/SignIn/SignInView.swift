// The first screen: sign in on genclass.dev in the system's sheet (Google, GitHub, an email and a password or a
// passkey: whatever the site offers), or look at the sample app. The app shows the sign-in code so the person can
// check it is the one on the page they approve.

import SwiftUI

struct SignInView: View {
    @Environment(Session.self) private var session

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 24)
            VStack(spacing: 18) {
                MarkView(size: 72).foregroundStyle(Theme.ink)
                Text("GenClass").font(.system(size: 34, weight: .bold)).foregroundStyle(Theme.ink)
                Text("See what breaks. Fix it live.").font(.title3).foregroundStyle(Theme.ink2)
            }
            Spacer(minLength: 24)
            VStack(spacing: 14) {
                switch session.signIn {
                case .idle, .failed:
                    if case .failed(let why) = session.signIn {
                        Text(why).font(.subheadline).foregroundStyle(Theme.red).multilineTextAlignment(.center)
                    }
                    Button("Sign in") { session.startSignIn() }.buttonStyle(SolidButton())
                    Text("With Google, GitHub, your email or a passkey. New here? The same button makes your free account.")
                        .font(.footnote).foregroundStyle(Theme.ink3).multilineTextAlignment(.center)
                    Button("See a sample app") { session.useSample() }
                        .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.green).padding(.top, 6)
                case .starting:
                    ProgressView().controlSize(.large).tint(Theme.green).frame(minHeight: 50)
                    Text("Getting a sign-in code").font(.subheadline).foregroundStyle(Theme.ink2)
                case .waiting(let code):
                    VStack(spacing: 6) {
                        Text("Your sign-in code").font(.footnote).foregroundStyle(Theme.ink3)
                        Text(code).font(.system(size: 30, weight: .semibold, design: .monospaced)).foregroundStyle(Theme.ink).textSelection(.enabled)
                        Text("Check that \(session.siteName) shows this code, then approve it there.")
                            .font(.subheadline).foregroundStyle(Theme.ink2).multilineTextAlignment(.center)
                    }
                    .panel(padding: 18)
                    HStack(spacing: 8) {
                        ProgressView().tint(Theme.green)
                        Text("Waiting for your approval").font(.subheadline).foregroundStyle(Theme.ink2)
                    }
                    .padding(.vertical, 4)
                    Button("Open the page again") { session.reopen() }.buttonStyle(QuietButton())
                    Button("Cancel") { session.cancelSignIn() }.font(.subheadline).foregroundStyle(Theme.ink3)
                }
            }
            .padding(.horizontal, 28)
            .padding(.bottom, 28)
            .animation(.easeInOut(duration: 0.2), value: session.signIn)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .page()
    }
}
