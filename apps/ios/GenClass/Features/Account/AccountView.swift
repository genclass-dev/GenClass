// The account: who is signed in, the plan and what it covers, the team, and signing out. Paying and changing a plan
// happen on genclass.dev in the browser; this screen only opens that page.
//
// Invariants:
// - The plan shown is the one the account works under, as the genclass command shows it (packages/cli/src/manage.mjs
//   plan): a member of a paying team sees the team's plan, whose team it is, the team's apps and history, never its
//   own Free (AccountDetail.workingTeamPlan); everyone else sees their own plan.
// - Every number is the server's (GET /api/cli/account); nothing is added up here.
// - Helper text on the plan card is ink2 or ink3, never amber (the owner's rule).

import SwiftUI

struct AccountView: View {
    @Environment(Store.self) private var store
    @Environment(Session.self) private var session

    var body: some View {
        ScrollView {
            VStack(spacing: Theme.gap) {
                if session.isSample {
                    Notice(title: "You are looking at the sample app", text: "Sign in to see your own app, watch your site live and ask Cluks about it.", action: "Sign in") { session.leaveSample() }
                } else if let account = session.account {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Signed in as").font(.footnote).foregroundStyle(Theme.ink3)
                        Text(account.label).font(.title3.weight(.semibold)).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                    }
                    .panel(padding: 16)

                    if let d = store.accountDetail {
                        if let t = d.workingTeamPlan {
                            TeamPlanCard(team: t)
                        } else {
                            OwnPlanCard(detail: d, billingURL: d.billingURL ?? store.overview?.billingURL, siteName: session.siteName)
                        }

                        if !d.members.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Team").sectionLabel()
                                ForEach(d.members, id: \.self) { m in
                                    Text(m).font(.subheadline).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                                }
                            }
                            .panel()
                        }
                    } else if let plan = store.overview?.plan {
                        // the overview's plan while the account's details load: the one the account works under
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Plan").sectionLabel()
                            Text(plan.name).font(.title3.weight(.semibold)).foregroundStyle(Theme.ink)
                            if plan.viaTeam { Text("On your team").font(.subheadline).foregroundStyle(Theme.ink2) }
                            if let e = store.accountError {
                                Text("Its details did not load. " + e.line).font(.footnote).foregroundStyle(Theme.ink3).padding(.top, 4)
                            }
                        }
                        .panel()
                    } else if let e = store.accountError {
                        // no Try again for an answer that asking again cannot change (a sign-in from before this route)
                        Notice(title: "Could not load your plan", text: e.line, action: e.isFinal ? nil : "Try again") { Task { await store.loadAccount() } }
                    }

                    VStack(alignment: .leading, spacing: 12) {
                        if let url = URL(string: "/account", relativeTo: session.host)?.absoluteURL {
                            Link(destination: url) { OpenRow(title: "Open \(session.siteName)", detail: "Add an app, sign-in methods, sessions", symbol: "safari") }
                            Divider().overlay(Theme.rule)
                        }
                        if let url = URL(string: "/privacy", relativeTo: session.host)?.absoluteURL {
                            Link(destination: url) { OpenRow(title: "Privacy", detail: nil, symbol: "hand.raised") }
                        }
                    }
                    .panel()

                    Button("Sign out") { session.signOut() }
                        .buttonStyle(QuietButton())
                        .padding(.top, 6)
                }
                Text(version).font(.caption).foregroundStyle(Theme.ink3).padding(.top, 8)
            }
            .padding(.horizontal, Theme.side)
            .padding(.vertical, 12)
        }
        .page()
        .navigationTitle("Account")
        .task { await store.loadAccount() }
        .refreshable { await store.loadAccount() }
    }

    private var version: String {
        let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let host = session.host == APIClient.production ? "" : " · " + (session.host.host ?? "")
        return "GenClass for iPhone " + v + host
    }
}

/**
 * The account's own plan, as `genclass plan` shows it: the name and price (or that GenClass set it up), the apps and
 * history it covers, the seats, when it ends or its trial does, and where to manage it.
 */
private struct OwnPlanCard: View {
    var detail: AccountDetail
    var billingURL: URL?
    var siteName: String

    var body: some View {
        let d = detail
        let comp = d.access == "comp"
        VStack(alignment: .leading, spacing: 12) {
            Text("Plan").sectionLabel()
            HStack(alignment: .firstTextBaseline) {
                Text(d.planName).font(.title3.weight(.semibold)).foregroundStyle(Theme.ink)
                Spacer()
                // a grant has no price (manage.mjs: "set up by GenClass")
                if comp {
                    Text("Set up by GenClass").font(.subheadline).foregroundStyle(Theme.ink2)
                } else if let p = d.planPrice {
                    Text(p).font(.subheadline).foregroundStyle(Theme.ink2)
                }
            }
            if let s = d.planSummary { Text(s).font(.subheadline).foregroundStyle(Theme.ink2) }
            HStack(alignment: .top, spacing: 10) {
                StatTile(label: "Apps", value: apps)
                if let h = d.historyDays { StatTile(label: "History", value: Format.plural(h, "day", "days")) }
                if let s = d.seats { StatTile(label: "Seats", value: "\(Format.number(d.seatsUsed)) of \(Format.number(s))") }
            }
            if d.cancels, let end = d.periodEnd {
                Text("Ends on " + end.formatted(date: .abbreviated, time: .omitted)).font(.footnote).foregroundStyle(Theme.ink3)
            } else if d.subscriptionStatus == "trialing", let end = d.periodEnd {
                Text("Free trial until " + end.formatted(date: .abbreviated, time: .omitted)).font(.footnote).foregroundStyle(Theme.ink3)
            }
            if let url = billingURL {
                Divider().overlay(Theme.rule)
                Link(destination: url) { OpenRow(title: "Manage plan", detail: "On \(siteName), in your browser", symbol: "creditcard") }
            }
        }
        .panel()
    }

    /** "2 of 3", or "2, no limit" for a plan without one or a grant (manage.mjs "Apps"). */
    private var apps: String {
        let used = Format.number(detail.appsUsed)
        guard let limit = detail.appsLimit, detail.access != "comp" else { return used + ", no limit" }
        return used + " of " + Format.number(limit)
    }
}

/**
 * The plan of the paying team the account has a seat in, as `genclass plan` shows it to a member (manage.mjs): the
 * team's plan, whose team, who pays for the seat, the team's apps and history. The owner manages it, so there is no
 * plan link here.
 */
private struct TeamPlanCard: View {
    var team: TeamPlan

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Plan").sectionLabel()
            VStack(alignment: .leading, spacing: 2) {
                Text(team.name).font(.title3.weight(.semibold)).foregroundStyle(Theme.ink)
                Text(team.teamLine).font(.subheadline).foregroundStyle(Theme.ink2).lineLimit(1).truncationMode(.middle)
            }
            HStack(alignment: .top, spacing: 10) {
                StatTile(label: "Team apps", value: team.appsLine)
                if let h = team.historyDays { StatTile(label: "History", value: Format.plural(h, "day", "days")) }
            }
            Text(seat + " Apps you add go into the team's account, under its plan.").font(.footnote).foregroundStyle(Theme.ink3)
        }
        .panel()
    }

    /** manage.mjs "Seat": GenClass's grant for the team, or the owner's payment */
    private var seat: String {
        team.source == "comp" ? "Your seat is set up by GenClass for the team." : "Your seat is paid for by the team's owner."
    }
}
