// Whether the genclass command runs for this account, asked of genclass.dev (`cli` in GET /api/cli/overview). Since
// genclass.dev's plans.json version 10 (2026-12-04, the owner: "keep pro limits on everything for the Free as well,
// and get loads of users") every plan has the whole command, Free too (entitlement `cli`): signed in, every command
// runs, and plans differ in apps, history, model runs and team (genclass.dev/pricing). A server that still sells the
// command (cli.paid false: an older or self-hosted one, or a plan file without `cli`) keeps the paywall it had (the
// owner's calls, 2026-11-13 and 2026-11-24): every command but the setup's (cli.mjs SETUP_COMMANDS: a sign-in only),
// the sign-in's, the plan's, help and remove shows the one way on, that plan with its free trial first, started in
// the browser.
//
// Invariants:
// - Nothing is sold before the setup: signing in shows no card, and the setup's commands need only the sign-in.
// - Signed out, a command signs in first (free); the server decides the rest after it.
// - The answer is genclass.dev's (api.mjs cliOf). A server that does not say locks nothing, and neither does one that
//   cannot be reached: its own routes refuse what its plan leaves out when it is back.
// - `cli.paid` says only that the command runs. Whether the account pays is its plan's (state.mjs accountPaid).
// - The command never says to go back to the terminal: it opens the checkout, waits for the payment itself and goes
//   on with the command that was asked for.
// - Without a terminal (--yes, --json, a coding agent) nothing is opened and nothing waits: one line with what to
//   do, and exit code 1.
// - Asked once per process: once the command is seen to run, the home's commands (home.mjs) go on without asking
//   again. The home's commands pass this gate like any other (the home can be opened before the sign-in, by q).

import { readCredentials } from "../../runtime/bin/lib/account.mjs";
import { accountLabel } from "../../runtime/bin/lib/init.mjs";
import { c, interactive, out } from "../../runtime/bin/lib/ui.mjs";
import { fetchOverview } from "./api.mjs";
import { clean, good, homeOpen, note, planCard, PROMPT, typed, warn } from "./tui.mjs";

let seen = false;
// how many items of a suggest answer the account's plan shows (the overview's suggestions.shown: null is all),
// remembered from the last overview read here; undefined when no server said (suggest/index.mjs)
let shown;
// the card was shown in this process (the home): a later command that needs Pro gets one line, not the card again
let cardShown = false;
// the last command was stopped by the gate: the home's after-command line (manage.mjs freeLine) is not said again
let refused = false;

/** For tests: forget that Pro was seen in this process. */
export const forgetPro = () => {
  seen = false;
  shown = undefined;
  cardShown = false;
  refused = false;
};

/** Whether the last gate stopped its command (read by the home after each command, then reset with resetRefused). */
export const wasRefused = () => refused;
export const resetRefused = () => {
  refused = false;
};

/** Whether this process has seen the command run for the account (the gate passed, or the plan was started here). */
export const proSeen = () => seen;

/**
 * How many items of a suggest answer the account's plan shows in full, as the last overview read in this process
 * said (null: all of them), or undefined when no server said.
 */
export const serverShown = () => shown;

/** Remembers what an overview said about the account (api.mjs fetchOverview), for serverShown. */
function heard(me) {
  if (me?.ok && me.suggestions && (me.suggestions.shown === null || Number.isInteger(me.suggestions.shown))) shown = me.suggestions.shown;
}

/**
 * Tells the runtime CLI's modules (init, connect) where a new app of this account goes, for the lines that say so:
 * a member of a paying team with no plan of their own adds apps to the team's account (genclass.dev puts them
 * there), not to their own. `who`: { plan, cli, teamPlan } from the overview (api.mjs fetchOverview, state.mjs).
 */
export function noteAccount(who) {
  const host = globalThis.__GENCLASS_CLI__;
  if (!host || typeof host !== "object" || !who) return;
  const member = who.plan?.via === "team" || who.cli?.via === "team" || (!!who.teamPlan && (!who.plan || who.plan.id === "free"));
  host.into = member ? "your team's account" : null;
}

/**
 * The one JSON answer for an account without Pro, whichever part of the command gives it (the gate, a route's 402,
 * `upgrade`): what is needed, where it starts, and the command that starts it. Signed out, the sign-in comes first.
 * @param {{ plan?: string, price?: string | null, trialDays?: number | null, checkoutUrl?: string } | null} cli
 */
export function needsProJson(cli, signedIn = true, from = null) {
  return {
    ok: false,
    error: `the genclass command comes with ${cli?.plan ?? "a paid plan"}`,
    needs_pro: true,
    signed_in: signedIn,
    plan: cli?.plan ?? null,
    price: cli?.price ?? null,
    trial_days: cli?.trialDays ?? null,
    checkout_url: cli?.checkoutUrl ?? null,
    // `upgrade` itself points at the checkout (opened in a browser), never at itself
    run: !signedIn ? "npx genclass login" : from === "upgrade" ? null : "npx genclass upgrade",
    ...(signedIn && from === "upgrade" ? { next: "open checkout_url in a browser to start the trial" } : {}),
  };
}

/**
 * What the paywall shows for an account without Pro: the server's plan card (its offer, in genclass.dev's words)
 * with the trial and checkout of `cli`.
 * @param {{ plan: string, price: string | null, trialDays: number | null, checkoutUrl: string }} cli
 * @param {object | null} offer the overview's `offer` (api.mjs offerOf), for the summary and the lines of the card
 */
export function proOffer(cli, offer) {
  return {
    plan: { name: cli.plan },
    price: cli.price ?? offer?.price ?? "",
    summary: offer?.summary ?? null,
    // an account whose trial is used has none left: the card does not promise one
    features: (offer?.features ?? []).filter((f) => cli.trialDays || !/days? free/i.test(f)),
    trialDays: cli.trialDays,
    checkoutUrl: cli.checkoutUrl,
  };
}

/** The one line the command says without a terminal, and after a stop: what it needs and where it starts. */
export function proLine(cli) {
  const start = cli.trialDays ? `start your ${cli.trialDays}-day free trial` : `start ${clean(cli.plan, 20)}`;
  return `The genclass command comes with ${clean(cli.plan, 20)}${cli.price ? ` (${clean(cli.price, 40)})` : ""}: ${start} at ${cli.checkoutUrl}`;
}

/**
 * The paywall, on a terminal: the card, then one question. Enter (or y) opens the checkout (genclass.dev sends the
 * person straight to Stripe, the trial first) and waits for the payment; anything else (q, n, s, exit) stops.
 * Without a terminal it prints proLine and opens nothing. Returns whether the account has Pro now.
 * @param {{ plan: string, price: string | null, trialDays: number | null, checkoutUrl: string }} cli
 * @param {object | null} offer
 * @param {{ yes?: boolean, json?: boolean, noBrowser?: boolean, card?: boolean, account?: string | null, lead?: string }} o
 *   `card`: the card without a terminal too; `account`: who it is for, said above the card (the checkout is the
 *   browser's account, so a person signed in there as someone else can tell); `lead`: one line above it all (the
 *   setup's "Your app is set up.")
 * @param {{ fetchFn?: typeof fetch, waitMs?: number, everyMs?: number }} [deps]
 */
export async function startPro(cli, offer, o = {}, deps = {}) {
  const card = proOffer(cli, offer);
  const heading = cli.trialDays ? `Start your ${cli.trialDays}-day free trial` : `genclass comes with ${clean(cli.plan, 20)}`;
  if (o.yes || o.json || !interactive()) {
    if (o.json) out(JSON.stringify(needsProJson(cli)));
    else {
      if (o.lead) {
        out();
        good(o.lead);
      }
      // `genclass plan` and `upgrade` show the card all the same: it is what they are for
      if (o.card && card.features.length) planCard(card, null, heading);
      out();
      warn(proLine(cli));
    }
    return false;
  }
  const start = cli.trialDays ? `start your ${cli.trialDays}-day free trial` : `start ${clean(cli.plan, 20)}`;
  // seen once in this process: one line from then on (the 0.3.9 user stories: the same card three times in four
  // commands). `genclass upgrade` and `plan` (o.card) are asked for it, so they show it again
  // `again`: the command's own words for that line (plan: what Pro has; setup: it goes on with Pro)
  if (cardShown && (o.short || o.again)) {
    out();
    note(`${o.again ?? `That comes with ${clean(cli.plan, 20)}.`} ${homeOpen() ? "Type upgrade" : "Run npx genclass upgrade"} to ${start}.`);
    refused = true;
    return false;
  }
  cardShown = true;
  if (o.lead) {
    out();
    good(o.lead);
  }
  if (o.account) {
    out();
    note(`For ${clean(o.account, 60)}`);
  }
  planCard(card, null, heading);
  // the price is on the card once; this says only how paying works
  note(
    cli.trialDays
      ? `Setting up is free; the rest of genclass comes with ${clean(cli.plan, 20)}. Your card is asked for on Stripe, and nothing is charged if you cancel before the trial ends.`
      : `Setting up is free; the rest of genclass comes with ${clean(cli.plan, 20)}, paid on Stripe.`,
  );
  out();
  const dot = c.gray("·");
  const a = await typed(`  ${PROMPT()} ${c.bold("Enter")} ${c.gray(cli.trialDays ? "to start the free trial" : `to start ${clean(cli.plan, 20)}`)} ${dot} ${c.bold("q")} ${c.gray("stop")}  `);
  // only Enter or a yes starts it: n, no, s, exit and q all stop, as q does everywhere else
  if (a === null || !/^(y|yes)?$/i.test(a.trim())) {
    out();
    note(`Not started. ${homeOpen() ? "Type upgrade" : "Run npx genclass upgrade"} any time to ${start}.`);
    // the line above is the way up: the prompt's Free line is not said again after it
    refused = true;
    return false;
  }
  const { checkout } = await import("./actions.mjs");
  if (await checkout({ ...card, pro: true }, o, deps)) {
    seen = true;
    // the plan just started shows every suggestion item (every paid plan, in plans.json version 9 and 10): never the
    // count the overview said before it
    shown = null;
    return true;
  }
  return false;
}

/**
 * The gate of the setup's commands (cli.mjs SETUP_COMMANDS: init, connect, analytics on): they need an account, not
 * Pro (the owner's call, 2026-11-24). Signed out on a terminal: the sign-in; without one, what to run. Signed in: the
 * runtime's lines are told where a new app goes (noteAccount). Returns 0 when the command may run, else 1.
 * @param {{ yes?: boolean, json?: boolean, noBrowser?: boolean }} o
 * @param {{ fetchFn?: typeof fetch, signIn?: (o: object) => Promise<string> }} [deps]
 */
export async function requireSignIn(o = {}, deps = {}) {
  refused = false;
  let creds = readCredentials();
  if (!creds) {
    if (o.yes || o.json || !interactive()) {
      if (o.json) out(JSON.stringify({ ok: false, error: "not signed in", signed_in: false, run: "npx genclass login" }));
      else {
        out();
        warn("Sign in first: npx genclass login. Setting your app up is free.");
      }
      return 1;
    }
    out();
    note("Sign in to genclass.dev first.");
    const signIn = deps.signIn ?? (await import("./actions.mjs")).signIn;
    if ((await signIn(o)) !== "done") return 1;
    creds = readCredentials();
    if (!creds) return 1;
  }
  const me = await fetchOverview(creds, deps);
  if (me.ok) noteAccount({ plan: me.plan, cli: me.cli, teamPlan: me.account?.teamPlan });
  heard(me);
  if (me.ok && me.cli?.paid) seen = true;
  return 0;
}

/**
 * The gate every command but cli.mjs FREE_COMMANDS and SETUP_COMMANDS passes first. Signed out: the sign-in (on a terminal), then the plan.
 * Returns 0 when the command may run, else the exit code to end with (1).
 * @param {{ yes?: boolean, json?: boolean, noBrowser?: boolean }} o
 * @param {{ fetchFn?: typeof fetch, signIn?: (o: object) => Promise<string>, waitMs?: number, everyMs?: number }} [deps]
 */
export async function requirePro(o = {}, deps = {}) {
  refused = false;
  if (seen) return 0;
  let creds = readCredentials();
  if (!creds) {
    // signed out: the account comes first, and it is free (plans.json version 10: every command works on Free); the
    // server says the rest once signed in
    if (o.yes || o.json || !interactive()) {
      if (o.json) out(JSON.stringify({ ok: false, error: "not signed in", signed_in: false, run: "npx genclass login" }));
      else if (o.print) process.stderr.write("genclass: sign in to genclass.dev first (free): npx genclass login\n");
      else {
        out();
        warn("Sign in to genclass.dev first (free): npx genclass login");
      }
      return 1;
    }
    out();
    note("Sign in to genclass.dev first (free).");
    const signIn = deps.signIn ?? (await import("./actions.mjs")).signIn;
    if ((await signIn(o)) !== "done") return 1;
    creds = readCredentials();
    if (!creds) return 1;
  }
  const me = await fetchOverview(creds, deps);
  if (me.ok) noteAccount({ plan: me.plan, cli: me.cli, teamPlan: me.account?.teamPlan });
  heard(me);
  // a server that cannot be reached, or one that does not say, locks nothing here (its own routes still do)
  if (!me.ok || !me.cli || me.cli.paid) {
    if (me.ok && me.cli?.paid) seen = true;
    return 0;
  }
  if (await startPro(me.cli, me.offer ?? null, { ...o, account: accountLabel(me.account), short: true }, deps)) {
    seen = true;
    out();
    return 0;
  }
  refused = true;
  return 1;
}

/**
 * After `genclass login`: no card (the owner's call, 2026-11-24: the setup comes first). An account the command runs
 * for (every plan since plans.json version 10) hears so in one line, with its plan's own name; on a server that still
 * sells the command, one without it hears, in one line, that the setup is free and the plan comes after it. Never
 * changes the login's exit code. Returns whether the command runs (true too when the server does not say or cannot
 * be reached: nothing is locked then).
 */
export async function afterLogin(o = {}, deps = {}) {
  const creds = readCredentials();
  if (!creds) return false;
  const me = await fetchOverview(creds, deps);
  if (me.ok) noteAccount({ plan: me.plan, cli: me.cli, teamPlan: me.account?.teamPlan });
  heard(me);
  if (!me.ok || !me.cli) return true;
  if (me.cli.paid) {
    seen = true;
    // the plan's own name (Free on Free), never a paid plan's for an account that has none
    if (!o.json) note(me.plan?.name ? `You are on ${clean(me.plan.name, 20)}: every genclass command works.` : "Every genclass command works.");
    return true;
  }
  if (!o.json) {
    const trial = me.cli.trialDays ? `${clean(me.cli.plan, 20)}'s ${me.cli.trialDays}-day free trial` : clean(me.cli.plan, 20);
    note(`Set up your app first, for free. ${trial} comes after that.`);
  }
  return false;
}
