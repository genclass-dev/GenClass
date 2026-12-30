// GenClass telemetry collector: a Cloudflare Worker that accepts batches from @genclass/runtime
// (packages/runtime/src/telemetry/*) and writes them, gzip-compressed JSON Lines, to R2.
//
// Privacy invariants (packages/runtime/TELEMETRY.md):
// - Never store the client IP, user agent, cookies or any request header. The only server-side additions are
//   `receivedAt` (ISO time) and `country` (Cloudflare's coarse two-letter `request.cf.country`).
// - Only the known top-level batch fields are kept; anything else is dropped.
// - Nothing from the request is logged (wrangler.toml disables observability).
//
// Routes: POST /v1/events (application/json or text/plain, so navigator.sendBeacon needs no CORS preflight),
// OPTIONS /v1/events (CORS preflight), GET /v1/health, POST /api/v1/installed (what `init` reports,
// src/installs.ts; also /v1/installed).
//
// Errors from apps with no web page (src/sentry.ts): POST /api/<number>/envelope/ and /api/<number>/store/ take what a
// Sentry SDK sends when its DSN names an app's project key (https://<key>@genclass.dev/1). Only its errors and
// messages are read, cut down to their type, message, place and stack frames, and counted for that app's dashboard
// (D1). Nothing else of the envelope is read, nothing of it reaches R2, and a key that is no app's is refused.
//
// Per-app tokens and dashboards (src/dashboard.ts, src/pages.ts; also routed on genclass.dev/{api/*,start*,dashboard*}):
// POST /api/projects, GET /api/projects/<secret>, POST and GET /start, GET /start/<secret>, GET /start/open-source (no account; no token to paste, init makes one unless the quiet choice is ticked), GET
// /dashboard/<secret>. A batch with a known top-level `token` is also aggregated into D1 for that app's dashboard;
// without one it is stored in R2 only, exactly as before. A token that is one of an app's extra keys (app_keys,
// migration 0022: the key of an app merged into it) is counted under that app's own key (dashboard.ts canonicalToken).
// Every plan includes the dashboard (billing/plans.json), so a private link opens it, also for an app with no account
// (Free). A plan file that left the dashboard out would open the locked page instead (src/locked.ts) and its stats
// would answer 402. Collection never depends on it: every known token is aggregated.
//
// Accounts (src/auth.ts, src/account-pages.ts; routed on genclass.dev/{login*,signup*,logout*,account*,auth/*} and
// /api/{auth,device,me,account}*): passkeys, Google and GitHub sign-in, sessions, the CLI's device flow, owned apps.
//
// The GitHub App, genclass-dev[bot] (src/github/*; routed on genclass.dev/github* and /api/github/*, /account/github):
// its webhook, its pages and the link between a repository and an app. Off, and every route above unchanged, until
// the app's secrets are set (src/github/config.ts).

import { routeSales } from "./sales.js";
import { routeInstalled } from "./installs.js";
import { lookAround } from "./milestones.js";
import { putWins } from "./wins.js";
import { framePage, routeWatch, watchApi, type RoomNamespace } from "./watch.js";
import { limitProblems, OBSERVE_HEADER, OBSERVE_REASON, observeOnly } from "./usage.js";
import { accountContext, authConfig, lockedError, routeAuth, runtimeHasTokens } from "./auth.js";
import {
  AGENT_MAX_BODY,
  agentReport,
  aggregate,
  createProject,
  canonicalToken,
  projectBySecret,
  projectsCreatedSince,
  randomBase62,
  RANGES,
  putFunnels,
  sanitizeName,
  sha256Hex,
  stats,
  stripAnalytics,
  lockPrompts,
  stripProblems,
  TOKEN_RE,
  type D1Like,
  type Range,
} from "./dashboard.js";
import { routeBilling } from "./billing.js";
import { routeTeam } from "./team-routes.js";
import { routeMove } from "./move.js";
import { routeAppsumo } from "./appsumo.js";
import { routeFounder } from "./founder-routes.js";
import { routeEventCodes } from "./event-codes.js";
import { routeReport } from "./report-routes.js";
import { routeCyber } from "./cyber.js";
import { routeInsights } from "./cluks-insights.js";
import { CYBER_SAFE_ORIGIN, cyberPublicPage } from "./cyber-ui.js";
import { routeUnsubscribe } from "./unsubscribe.js";
import type { EmailBinding } from "./report.js";
import type { GithubEnv } from "./github/config.js";
import { routeGithub } from "./github/http.js";
import { linkRanges } from "./shopify/billing.js";
import { routeShare } from "./share.js";
import { routeShopify, shopifyFrame } from "./shopify/routes.js";
import type { ShopifyEnv } from "./shopify/session.js";
import { routeCli } from "./cli.js";
import { routeCluks } from "./cluks.js";
import { json, readCapped } from "./http.js";
import { afterBatch } from "./paid.js";
import { inflate, parseEnvelope, readEvents, SENTRY_MAX_BODY, SENTRY_MAX_DECODED, SENTRY_PATH, sentryKey, storeEnvelope } from "./sentry.js";
import { finish as platformFinish, INGEST_PATH, ingestRoute, OTLP_PATH, otlpRoute, type IngestOptions } from "./platform/ingest.js";
import { PLATFORM_STORES } from "./platform/stores.js";
import { platformAlerts } from "./platform/alerts.js";
import { readItems, sentryRateLimitHeader, sentryToBatch } from "./platform/sentry-items.js";
import { routePlatform } from "./platform/api.js";
import { carryBefore, teeUpstream } from "./platform/upstream.js";
import { dashboardPage, notFoundPage, openSourcePage, ownEndpoint, securityHeaders, setupCommand, setupPage, startPage } from "./pages.js";
import { lockedLink } from "./locked.js";
import { querySource, sourceParams, withSource } from "./source.js";
import { selfPage, type SelfEnv } from "./self.js";
import { applyLock, linkSession, linkUnlocked, lockKind, lockedJson, readBody, readLock, routeLink, startPasskeyOptions, unlockPage } from "./link-lock.js";
import { countryOf, firstPlanWith, hasAnalytics, hasDashboard, hasProblems, hasPrompts, pickRange, problemsLock, projectAccess, usePrivatePlans, viewRanges } from "./plans.js";
import { SAMPLE_PROJECT, SAMPLE_SECRET, sampleStats } from "./sample.js";

export const SCHEMA = "genclass-telemetry/1";
export const MAX_BODY_BYTES = 256 * 1024;
export const MAX_EVENTS = 500;

/** The subset of the R2 binding this worker uses (avoids a dependency on @cloudflare/workers-types). */
export interface BucketLike {
  put(key: string, value: ArrayBuffer | Uint8Array, options?: { httpMetadata?: Record<string, string> }): Promise<unknown>;
  /** The export (src/export.ts) reads stored batches back and the sweep deletes export copies. */
  get?(key: string): Promise<{ arrayBuffer(): Promise<ArrayBuffer> } | null>;
  delete?(keys: string | string[]): Promise<unknown>;
  /** Live Watch reads a recording's chunks in order and the sweep deletes old ones (src/watch.ts). */
  list?(o: { prefix: string; startAfter?: string; limit?: number; cursor?: string }): Promise<{ objects: { key: string; size?: number }[]; truncated: boolean; cursor?: string }>;
}

export interface RateLimiterLike {
  limit(o: { key: string }): Promise<{ success: boolean }>;
}

export interface Env extends GithubEnv, SelfEnv, ShopifyEnv {
  BUCKET: BucketLike;
  /** D1 `genclass-dashboard` (projects and aggregates). Without it the worker is the plain R2 collector. */
  DB?: D1Like;
  /** Workers Rate Limiting binding for project creation (10 / 60 s per client). */
  CREATE_LIMITER?: RateLimiterLike;
  /** Workers Rate Limiting binding for batches (60 / 60 s per client IP; the IP is only the counter key, never stored). */
  LIMIT?: RateLimiterLike;
  /** Workers Rate Limiting binding for batches per session id (the `sid` in the body). */
  SESSION_LIMIT?: RateLimiterLike;
  /** Requests with errors a minute, per app and address, on the platform's intake (src/platform/ingest.ts holdErrors). */
  ERROR_LIMIT?: RateLimiterLike;
  /** Service binding to the site worker (`genclass-site`), for genclass.dev paths this worker does not serve. */
  SITE?: { fetch(request: Request): Promise<Response> };
  /** Origin used in dashboard links (default https://genclass.dev). */
  DASHBOARD_ORIGIN?: string;
  /** Workers Rate Limiting binding for sign-up, sign-in options and the device flow (20 / 60 s per client and route). */
  AUTH_LIMIT?: RateLimiterLike;
  /** The origin accounts live on: cookies, the CSRF Origin check, WebAuthn and OAuth redirects (default https://genclass.dev). */
  AUTH_ORIGIN?: string;
  /** WebAuthn relying party id (default genclass.dev). */
  AUTH_RP_ID?: string;
  /** The newest @genclass/runtime on npm, on any dist-tag (a var in wrangler.toml): "0.3.0-beta.0" once release.yml
   * has published the beta. Below 0.3.0-beta.0 the Connect panel, /start and private dashboards say first that
   * project keys and `login` are not published yet; unset counts as not published. */
  RUNTIME_ON_NPM?: string;
  /** Google sign-in (Worker secrets). The Google button is shown only when both are set. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** GitHub sign-in (Worker secrets). The GitHub button is shown only when both are set. */
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** Paid plans (src/plans.ts, src/stripe.ts; Worker secrets). A live key (sk_live_) puts them on sale and the Free
   * plan's limits apply; a test key (sk_test_) lets only the accounts in STRIPE_TEST_ACCOUNTS (emails or account ids,
   * comma-separated) buy, with no limits for anyone. The webhook checks STRIPE_WEBHOOK_SECRET with a live key and
   * STRIPE_WEBHOOK_SECRET_TEST with a test key (503 without it). */
  STRIPE_SECRET_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_WEBHOOK_SECRET_TEST?: string;
  STRIPE_TEST_ACCOUNTS?: string;
  /** Private prices for some plans (src/plans.ts usePrivatePlans); a secret, never in wrangler.toml. */
  PLANS_PRIVATE?: string;
  /** GenClass's own Billing Portal configuration (bpc_...), for a live key and for a test key; scripts/stripe-setup.mjs
   * stores the one for its key's mode. Without it the portal answers 503. */
  STRIPE_PORTAL_CONFIGURATION?: string;
  STRIPE_PORTAL_CONFIGURATION_TEST?: string;
  /** The publishable key (pk_live_ or pk_test_, the same mode as STRIPE_SECRET_KEY; public, a var or a secret): with
   * it, Checkout is embedded in genclass.dev (/account/billing/start, Stripe's Embedded Checkout); without it, or in
   * the other mode, Checkout stays on Stripe's own page (src/stripe.ts publishableKey). */
  STRIPE_PUBLISHABLE_KEY?: string;
  /** Worker var (wrangler.toml, "off" until verified): "on" makes the Checkout of a plan marked managed_payments in
   * billing/plans.json (none today) use Stripe Managed Payments (Stripe, through Link, is the merchant of record).
   * Unset or "off" sells every plan on standard Checkout (src/stripe.ts managedPayments). */
  MANAGED_PAYMENTS?: string;
  /** "open": every account has the grant plan, nothing is locked (a self-hosted collector; src/plans.ts planGatesOpen). */
  PLAN_GATES?: string;
  /** Get started's command (src/onboard.ts onboardReady): "on" gives `npx genclass onboard <code>`, "off" the plain
   *  `npx genclass`; unset, the onboard command once npm's published genclass has it (0.3.17 and later). */
  ONBOARD_CLI?: string;
  /** `genclass suggest` (src/suggest.ts): the key of the model that writes the plan (a Worker secret). Without it the
   * plan is ordered by the checks' own weights and no model is asked. Never returned, logged or stored. */
  OPENAI_API_KEY?: string;
  /** AppSumo codes (src/appsumo.ts): the secret every code is signed with (a Worker secret; scripts/appsumo-codes.mjs
   * makes the codes with it). Without it /account/appsumo says codes are not set up and every code is refused. */
  APPSUMO_CODE_SECRET?: string;
  /** The model asked (a var in wrangler.toml; default src/suggest.ts DEFAULT_MODEL). */
  SUGGEST_MODEL?: string;
  /** The most model calls this server makes a UTC day, for everyone together (a var in wrangler.toml; default
   * src/model-budget.ts MODEL_CALLS_PER_DAY). 0 asks no model. */
  MODEL_CALLS_PER_DAY?: string;
  /** Export pages per account per minute (src/billing.ts); without it the export is not rate-limited. */
  EXPORT_LIMIT?: RateLimiterLike;
  /** Cyber Safe's reads of one website a minute, across all users (src/cyber.ts; the key is a hash of the host).
   * Without it only each check's own limits apply. */
  CYBER_LIMIT?: RateLimiterLike;
  /** Cyber Safe's limits on one check of a site (vars, src/cyber-detect.ts CYBER_LIMITS; unset: the defaults there):
   * requests to the site, script reads at once, milliseconds between two starts, scripts read. */
  CYBER_MAX_REQUESTS?: string;
  CYBER_CONCURRENCY?: string;
  CYBER_GAP_MS?: string;
  CYBER_MAX_SCRIPTS?: string;
  /** 32 bytes, base64: encrypts forwarding settings at rest (src/forward.ts). Without it they cannot be saved. */
  INTEGRATIONS_KEY?: string;
  /** Cloudflare Email Sending (`[[send_email]]` in wrangler.toml): GenClass reports and alerts (src/report.ts). Without
   * it nothing is emailed and the report settings page says so. */
  EMAIL?: EmailBinding;
  /** Where a short notice goes when someone unsubscribes on /unsubscribe (src/unsubscribe.ts); none when unset. */
  UNSUBSCRIBE_NOTIFY?: string;
  /** The ISO time from which a terminal's approval covers the platform's routes (src/cli.ts platformFrom). Unset: none does. */
  CLI_PLATFORM_FROM?: string;
  /** The emails from Karan (src/founder.ts): the ISO date since when a new account gets them. Unset: none are sent. */
  FOUNDER_EMAILS_FROM?: string;
  /** The inbox mail to karan@genclass.dev goes on to (a secret; an address Email Routing has verified). */
  FOUNDER_INBOX?: string;
  /** The company's postal address, for the last lines of those emails (a secret, not a var: this repository is public); left out while unset. */
  FOUNDER_ADDRESS?: string;
  /** Live Watch's rooms (src/watch.ts WatchRoom, a Durable Object; wrangler.toml `WATCH`). Without it recordings
   * still work and Live Watch says it is not set up. */
  WATCH?: RoomNamespace;
  /** Optional https URL that gets short JSON notices: a Custom purchase, a duplicate subscription, a plan switch
   * that needs a refund by hand, a billing record holding something that is not GenClass's, a day whose model calls
   * are used up. */
  NOTIFY_WEBHOOK?: string;
}

const CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
  // the runtime reads this one header of ingest's reply (src/usage.ts): observe only, past the plan's live-fix limit
  "access-control-expose-headers": OBSERVE_HEADER,
};

export function reply(status: number, body: unknown, extra?: Record<string, string>): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { ...CORS, "content-type": "application/json", "cache-control": "no-store", ...(extra ?? {}) },
  });
}

/** Path-segment-safe version label: `[A-Za-z0-9._+-]`, at most 40 chars, else `fallback`. */
export function pathLabel(v: unknown, fallback: string): string {
  if (typeof v !== "string") return fallback;
  const s = v.trim();
  return /^[A-Za-z0-9._+-]{1,40}$/.test(s) ? s : fallback;
}

export interface Batch {
  schema: string;
  sid: string;
  sent: number;
  runtime: string;
  model: string | null;
  /** Per-app token (`gc_` + 22 base62), only when present and well-formed. */
  token?: string;
  events: Record<string, unknown>[];
}

/** Validate a parsed body. Returns the normalised batch (unknown top-level fields dropped) or an error string. */
export function validate(body: unknown): Batch | string {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return "body must be a JSON object";
  const b = body as Record<string, unknown>;
  if (b.schema !== SCHEMA) return `schema must be "${SCHEMA}"`;
  if (typeof b.sid !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(b.sid)) return "sid must be 8-64 chars [A-Za-z0-9_-]";
  if (typeof b.sent !== "number" || !Number.isFinite(b.sent)) return "sent must be a finite number";
  if (typeof b.runtime !== "string" || b.runtime.length === 0 || b.runtime.length > 40) return "runtime must be a version string";
  if (b.model !== null && b.model !== undefined && (typeof b.model !== "string" || b.model.length > 80)) {
    return "model must be a string or null";
  }
  if (!Array.isArray(b.events)) return "events must be an array";
  if (b.events.length === 0) return "events must not be empty";
  if (b.events.length > MAX_EVENTS) return `at most ${MAX_EVENTS} events per batch`;
  for (const e of b.events) {
    if (e === null || typeof e !== "object" || Array.isArray(e)) return "each event must be an object";
    const t = (e as Record<string, unknown>).t;
    if (typeof t !== "string" || t.length === 0 || t.length > 32) return "each event needs a string type `t`";
  }
  return {
    schema: SCHEMA,
    sid: b.sid,
    sent: b.sent,
    runtime: b.runtime,
    model: typeof b.model === "string" ? b.model : null,
    // optional; a missing or malformed token never rejects the batch (it is simply not attributed to an app)
    ...(typeof b.token === "string" && TOKEN_RE.test(b.token) ? { token: b.token } : {}),
    events: b.events as Record<string, unknown>[],
  };
}

async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export interface HandleOptions {
  /** Injected for tests. */
  now?: () => Date;
  uuid?: () => string;
  /** Outgoing requests to Google and GitHub during sign-in (the global fetch in production; tests mock it). */
  fetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** The pause before GitHub is asked a second time (github/http.ts connectCallback): a timer in production; tests do not wait. */
  wait?: (ms: number) => Promise<void>;
  /** ctx.waitUntil in production (it holds ingest if the client goes away; aggregation runs after the response); tests await inline. */
  waitUntil?: (p: Promise<unknown>) => void;
  /** Requests on genclass.dev that this worker does not serve go on to the site (fetch in production). */
  passthrough?: (request: Request) => Promise<Response>;
}

/**
 * Every request. Its own dashboard and account pages go out with GenClass on them (src/self.ts), and a store's own
 * dashboard may be framed by that store's Shopify admin (src/shopify/routes.ts shopifyFrame); nothing else is changed.
 */
export async function handle(request: Request, env: Env, opts: HandleOptions = {}): Promise<Response> {
  return shopifyFrame(request, env, await selfPage(request, env, await serve(request, env, opts)));
}

async function serve(request: Request, env: Env, opts: HandleOptions): Promise<Response> {
  usePrivatePlans(env.PLANS_PRIVATE);
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");

  if (path === "/v1/health" && (request.method === "GET" || request.method === "HEAD")) {
    return reply(200, { ok: true, schema: SCHEMA });
  }
  if (path === "/v1/events" || path === "/api/v1/events") {
    // A client that goes away (a browser being shut down) cancels the handler unless waitUntil holds it: without this a
    // batch could reach R2 and never be counted, or be lost before R2.
    const res = ingest(request, env, opts);
    opts.waitUntil?.(res.catch(() => undefined));
    return res;
  }
  // what `npx @genclass/runtime init` reports once GenClass is in an app (src/installs.ts): /v1/installed
  const installed = await routeInstalled(request, path, env, opts);
  if (installed) return installed;
  // the platform (src/platform/): what GenClass's own SDKs send (genclass-ingest/1) and what an OpenTelemetry exporter
  // sends (OTLP/HTTP), held by waitUntil as batches are
  if (INGEST_PATH.test(path)) {
    const res = ingestRoute(request, url, env, platformOptions(env, opts));
    opts.waitUntil?.(res.catch(() => undefined));
    return res;
  }
  const otlp = OTLP_PATH.exec(path);
  if (otlp) {
    const res = otlpRoute(request, url, otlp[1] as "traces" | "logs" | "metrics", env, platformOptions(env, opts));
    opts.waitUntil?.(res.catch(() => undefined));
    return res;
  }
  // what a Sentry SDK sends (src/sentry.ts): /api/<number>/envelope and /store
  const sentry = SENTRY_PATH.exec(path);
  if (sentry) {
    const res = sentryIngest(request, url, sentry[1] === "store", env, opts);
    opts.waitUntil?.(res.catch(() => undefined));
    return res;
  }
  // Live Watch and recordings (src/watch.ts): /v1/watch, /v1/watch/ok, and the same under /api
  const watch = await routeWatch(request, url, path, env, opts);
  if (watch) return watch;
  // the site's Contact sales form (src/sales.ts): /api/sales
  const sales = await routeSales(request, path, env, opts);
  if (sales) return sales;
  // the GitHub App's routes first: /account/github and /api/account/github sit under the account routes' prefixes
  const github = await routeGithub(request, url, path, env, opts);
  if (github) return github;
  // GenClass for Shopify (src/shopify/*): /shopify*, and /account/shopify/<code> + /api/account/shopify/<code>, before
  // the account routes take those prefixes
  const shopify = await routeShopify(request, url, path, env, opts);
  if (shopify) return shopify;
  // the `genclass` command's routes (src/cli.ts): /api/cli/*
  const cli = await routeCli(request, url, path, env, opts);
  if (cli) return cli;
  // the platform's reads and settings (src/platform/api.ts): /api/account/projects/<id>/platform/*,
  // /api/projects/<secret>/platform/* and CI's /api/platform/*, before the account and private-link routes take them
  const platform = await routePlatform(request, url, path, env, opts);
  if (platform) return platform;
  // Cluks, the dashboard's helper (src/cluks.ts): /api/cluks
  const cluks = await routeCluks(request, url, path, env, opts);
  if (cluks) return cluks;
  const billing = await routeBilling(request, url, path, env, opts);
  if (billing) return billing;
  // teams (src/team-routes.ts): /api/team and the invite page /account/join/<code>, before the account routes
  const team = await routeTeam(request, url, path, env, opts);
  if (team) return team;
  // moving a project to another account (src/move.ts), before the account routes take /api/account/projects/<id>
  const move = await routeMove(request, url, path, env, opts);
  if (move) return move;
  // AppSumo codes (src/appsumo.ts): the redeem page /account/appsumo and /api/account/appsumo, before the account routes
  const appsumo = await routeAppsumo(request, url, path, env, opts);
  if (appsumo) return appsumo;
  // event codes (src/event-codes.ts): the redeem page /account/event and /api/account/event, before the account routes
  const event = await routeEventCodes(request, url, path, env, opts);
  if (event) return event;
  // shared clips (src/share.ts): /s/<id> for anyone, /api/account/projects/<id>/shares for the app's owner
  const share = await routeShare(request, url, path, env, opts);
  if (share) return share;
  // Cyber Safe (src/cyber.ts): /api/account/projects/<id>/cyber (signed in) and /api/cyber/check (public), before the account routes
  if (path === "/api/cyber/check" || /^\/api\/account\/projects\/[^/]+\/cyber$/.test(path)) {
    const cc = path === "/api/cyber/check" ? null : accountContext(request, url, env, opts);
    // without a database the account routes below answer "accounts unavailable"
    const cy = path === "/api/cyber/check" || cc ? await routeCyber(cc, request, path, (u, i) => fetch(u, i as RequestInit), { env, wait: opts.wait }) : null;
    if (cy) return cy;
  }
  // Cluks's suggestions from recordings and the problems they show (src/cluks-insights.ts), before the account routes
  if (/^\/api\/account\/projects\/[^/]+\/cluks\/(insights|problems)$/.test(path)) {
    const ic = accountContext(request, url, env, opts);
    const ins = ic ? await routeInsights(ic, request, path, (u, i) => fetch(u, i)) : null;
    if (ins) return ins;
  }
  // email reports (src/report-routes.ts): /account/report*, /api/account/report*, /api/report/*, before the account routes
  const report = await routeReport(request, url, path, env, opts);
  if (report) return report;
  // the page that stops the emails from Karan (src/founder-routes.ts): /account/from-karan, /api/founder/stop
  const founder = await routeFounder(request, url, path, env, opts);
  if (founder) return founder;
  // the unsubscribe page for email written by hand (src/unsubscribe.ts): /unsubscribe
  const unsubscribe = await routeUnsubscribe(request, path, env, opts);
  if (unsubscribe) return unsubscribe;
  const account = await routeAuth(request, url, path, env, opts);
  if (account) return account;
  const site = await routeSite(request, url, path, env, opts);
  if (site) return site;
  // On genclass.dev, anything else under the routed prefixes belongs to the site.
  if (!url.hostname.endsWith(".workers.dev") && url.hostname !== "localhost" && opts.passthrough !== undefined) {
    return opts.passthrough(request);
  }
  return reply(404, { ok: false, error: "not found" });
}

/**
 * How the platform's routes store: every store, the request's time, and the batches' ceiling per client address (LIMIT,
 * 1,200 a minute) keyed by the app and a hash of the address, so many pages or servers behind one address share it
 * per app. A Sentry SDK sends one envelope per transaction; past the ceiling it is told which categories to hold.
 */
function platformOptions(env: Env, opts: HandleOptions): IngestOptions {
  return {
    now: (opts.now ?? (() => new Date()))(),
    stores: PLATFORM_STORES,
    limiter: env.LIMIT,
    // what the stores saw that the app's owner may want at once (src/platform/alerts.ts; after the answer, never failing it)
    onChanges: async (ctx, changes) => void (await platformAlerts(ctx.env, changes, ctx.now, opts.fetch ?? ((u: string, i?: RequestInit) => fetch(u, i)))),
    ...(opts.waitUntil ? { waitUntil: opts.waitUntil } : {}),
  };
}

/** One limiter check. A missing or failing limiter lets the request through (the limiters are best effort). */
async function allowed(limiter: RateLimiterLike | undefined, key: string): Promise<boolean> {
  if (!limiter) return true;
  try {
    return (await limiter.limit({ key })).success;
  } catch {
    return true;
  }
}

async function ingest(request: Request, env: Env, opts: HandleOptions): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "POST") return reply(405, { ok: false, error: "method not allowed" });

  const ct = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (ct !== "application/json" && ct !== "text/plain") {
    return reply(415, { ok: false, error: "content-type must be application/json or text/plain" });
  }

  // Abuse guard, per IP: a ceiling high enough for an office or campus behind one address (the runtime sends at most
  // one batch every 10 s per page, and since 0.2.2 a page stops sending after 3 failed requests in a row, so a low
  // per-IP limit would silence every page behind a shared NAT for good). The per-session budget below is the tight one.
  if (!(await allowed(env.LIMIT, request.headers.get("cf-connecting-ip") ?? "unknown"))) {
    return reply(429, { ok: false, error: "too many batches; slow down" });
  }

  const raw = await readCapped(request, MAX_BODY_BYTES);
  if (raw === null) return reply(413, { ok: false, error: `body over ${MAX_BODY_BYTES} bytes` });

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return reply(400, { ok: false, error: "invalid JSON" });
  }
  const batch = validate(parsed);
  if (typeof batch === "string") return reply(400, { ok: false, error: batch });
  // Per session: one page sends about 6 batches a minute; the budget leaves room for flushes on hide and unload.
  if (!(await allowed(env.SESSION_LIMIT, `sid:${batch.sid}`))) return reply(429, { ok: false, error: "too many batches; slow down" });

  const now = (opts.now ?? (() => new Date()))();
  const receivedAt = now.toISOString();
  // Coarse country only; never the IP, colo, city, ASN or any header.
  const cf = (request as unknown as { cf?: { country?: unknown } }).cf;
  const country = typeof cf?.country === "string" && /^[A-Z0-9]{2}$/.test(cf.country) ? cf.country : null;

  const meta = {
    sid: batch.sid, runtime: batch.runtime, model: batch.model, sent: batch.sent, receivedAt, country,
    ...(batch.token ? { token: batch.token } : {}),
  };
  const lines = batch.events.map((event) => JSON.stringify({ ...meta, event })).join("\n") + "\n";

  const dt = receivedAt.slice(0, 10);
  const rt = pathLabel(batch.runtime, "unknown");
  const model = pathLabel(batch.model, "none");
  const id = (opts.uuid ?? (() => crypto.randomUUID()))();
  const key = `events/dt=${dt}/rt=${rt}/model=${model}/${id}.jsonl.gz`;

  const gz = await gzip(lines);
  try {
    await env.BUCKET.put(key, gz, {
      httpMetadata: { contentType: "application/gzip" },
    });
  } catch {
    return reply(503, { ok: false, error: "storage unavailable" });
  }

  // Past its plan's live fixes for the month, the runtime is told to observe only (src/usage.ts): read before this
  // batch is counted (cached a minute), so the batch itself is stored and counted the same either way.
  const db = env.DB;
  // the app this batch belongs to, by its own key: an app's extra key (app_keys, migration 0022) counts as that key
  const token = batch.token && db ? await canonicalToken(db, batch.token, now.getTime()).catch(() => null) : null;
  const observe = token && db ? await observeOnly(db, env, token, now).catch(() => false) : false;
  // Dashboard aggregation for a known token. Never affects the response (failures are swallowed).
  if (token && db) {
    const task = (async () => {
      await aggregate(db, token, { ...batch, country }, now).catch(() => undefined);
      // export index, and forwarding for apps on a paid plan (src/paid.ts)
      const f = opts.fetch ?? ((u: string, i?: RequestInit) => fetch(u, i));
      await afterBatch(env, db, { token, runtime: batch.runtime, model: batch.model, events: batch.events, key, gz, received: receivedAt, id }, now, f);
    })().catch(() => undefined);
    if (opts.waitUntil) opts.waitUntil(task);
    else await task;
  }
  return reply(202, { ok: true, accepted: batch.events.length }, observe ? { [OBSERVE_HEADER]: OBSERVE_REASON } : undefined);
}

/**
 * POST /api/<number>/envelope/ (and the older /api/<number>/store/): what a Sentry SDK sends, for an app with no web
 * page for the runtime to run in (src/sentry.ts). The DSN's key must be an app's project key. The envelope's errors
 * and messages are cut down to errorRow's fields and counted for that app's dashboard; nothing else of it is read,
 * and nothing is written to R2. Answers what an SDK expects: 200 with the event's id, 429 with Retry-After.
 */
async function sentryIngest(request: Request, url: URL, store: boolean, env: Env, opts: HandleOptions): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: { ...CORS, "access-control-allow-headers": "content-type, content-encoding, x-sentry-auth", "access-control-expose-headers": "x-sentry-rate-limits, retry-after" } });
  }
  if (request.method !== "POST") return reply(405, { ok: false, error: "method not allowed" });
  const slow = (): Response => reply(429, { ok: false, error: "too many events; slow down" }, { "retry-after": "60" });
  // the same ceiling per client address as batches (the address is the counter's key only, never stored)
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  if (!(await allowed(env.LIMIT, ip))) return slow();
  const db = env.DB;
  if (!db) return reply(503, { ok: false, error: "dashboards unavailable" });
  const now = (opts.now ?? (() => new Date()))();
  const unavailable = (): Response => reply(503, { ok: false, error: "storage unavailable" }, { "retry-after": "60" });
  // the app a key belongs to (an app's extra key counts as that app's own, as for batches); none: nothing is kept.
  // A lookup that fails is not "no such app": the SDK is told to come back, never that its DSN is wrong
  let down = false;
  const appOf = async (key: string | null): Promise<string | null> =>
    key
      ? canonicalToken(db, key, now.getTime()).catch(() => {
          down = true;
          return null;
        })
      : null;
  const refused = (): Response => (down ? unavailable() : reply(403, { ok: false, error: "the DSN's key is not a GenClass project key (gc_...)" }));
  // an SDK names its key on the request itself (the header, or the query): that one is checked before the body is read
  const named = sentryKey(request, url, {});
  let token = await appOf(named);
  if (named && !token) return refused();

  const raw = await readCapped(request, SENTRY_MAX_BODY);
  if (raw === null) return reply(413, { ok: false, error: `body over ${SENTRY_MAX_BODY} bytes` });
  const body = await inflate(raw, request.headers.get("content-encoding"), SENTRY_MAX_DECODED);
  if (body === "too large") return reply(413, { ok: false, error: `body over ${SENTRY_MAX_DECODED} bytes once decoded` });
  if (body === "unsupported") return reply(415, { ok: false, error: "content-encoding must be gzip, deflate or br" });
  if (body === "invalid") return reply(400, { ok: false, error: "the body is not what its content-encoding says" });
  // only header lines are parsed here: the events' own JSON waits until the key is known to be an app's
  const envelope = store ? storeEnvelope(body) : parseEnvelope(body);
  if (!envelope) return store ? reply(413, { ok: false, error: "the event is too large" }) : reply(400, { ok: false, error: "not a Sentry envelope" });
  // else the envelope's own header may carry the DSN
  token ??= await appOf(sentryKey(request, url, envelope.header));
  if (!token) return refused();
  // the app's own Sentry project gets the body as it came, whatever GenClass keeps of it or answers (src/platform/upstream.ts)
  await teeUpstream(request, raw, store, env, db, token, now, opts);

  const read = readEvents(envelope);
  if (store && read.bad) return reply(400, { ok: false, error: "invalid JSON" });
  // the SDK's own id for its event: its answer, and what tells a send from the same one sent again (a batch's sid)
  const id = read.id ?? (opts.uuid ?? (() => crypto.randomUUID()))().replace(/-/g, "");
  if (read.events.length) {
    // per app and client address: an app stuck in an error loop is told to back off (the SDK reads Retry-After)
    if (!(await allowed(env.SESSION_LIMIT, `err:${(await sha256Hex(`${token}:${ip}`)).slice(0, 32)}`))) return slow();
    // the errors this app had before the platform kept issues, so none of them is announced as new
    await carryBefore(db, token, now);
    try {
      await aggregate(db, token, { sid: id, runtime: "sentry", model: null, events: read.events, errors: true }, now);
    } catch {
      return unavailable();
    }
  }
  // The platform's stores (src/platform/, AGENTS.md rule 15): every item kind model.ts keeps (errors as issues,
  // transactions and spans, logs, metrics, check-ins, sessions), through its cleaners. The errors table above is
  // filled exactly as before; a store that fails never changes the answer the SDK gets for it.
  const items = store ? { header: {}, items: [{ type: "event", headers: {}, payload: body }], truncated: false } : readItems(body);
  if (items) {
    const { batch } = sentryToBatch(items, now.getTime());
    const limits = { "access-control-expose-headers": "x-sentry-rate-limits, retry-after" };
    const answered = await platformFinish(request, env, token, [batch], platformOptions(env, opts), (status, t) => {
      if (status === 429) {
        const kinds = Object.fromEntries(Object.entries(t.accepted).map(([k, n]) => [k, n || 1]));
        const header = sentryRateLimitHeader(kinds, 60);
        return reply(429, { ok: false, error: "too many events; slow down" }, { "retry-after": "60", ...limits, ...(header ? { "x-sentry-rate-limits": header } : {}) });
      }
      return reply(200, { id }, limits);
    });
    // an error event was counted above: a limiter's refusal here is the platform's, and the SDK keeps sending errors
    if (answered.status === 429 && read.events.length) return reply(200, { id }, limits);
    return answered;
  }
  return reply(200, { id });
}

// ------------------------------------------------------------------------------------------ tokens and dashboards


/** Global ceiling on anonymous project creation (all clients together; apps created in accounts count separately). */
export const MAX_PROJECTS_PER_MINUTE = 60;

const PROJECT_CORS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "86400",
};

function html(status: number, body: string, nonce: string): Response {
  return new Response(body, { status, headers: securityHeaders(nonce) });
}

/** Why a new anonymous app must wait, or null: the per-client limiter (a hash of the IP, never stored), then a global ceiling. */
/** Where the plans are, for an answer that says a plan leaves something out. */
const upgradeUrl = (env: Env): string => `${authConfig(env).origin}/account/billing`;
/** Why a private link's funnels cannot be changed on a plan without visitor analytics. */
const analyticsError = (env: Env): string => {
  const plan = firstPlanWith("analytics");
  return `funnels are part of visitor analytics${plan ? `, which comes with the ${plan.name} plan` : ""}; see the plans at ${upgradeUrl(env)}`;
};

async function creationLimited(request: Request, db: D1Like, env: Env, now: Date): Promise<string | null> {
  const busy = "too many projects created; try again in a minute";
  if (env.CREATE_LIMITER) {
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    const { success } = await env.CREATE_LIMITER.limit({ key: (await sha256Hex(`create:${ip}`)).slice(0, 32) });
    if (!success) return busy;
  }
  // Backstop for the (per-location, eventually consistent) limiter: a global ceiling on new projects per minute.
  return (await projectsCreatedSince(db, new Date(now.getTime() - 60_000), "anonymous")) >= MAX_PROJECTS_PER_MINUTE ? busy : null;
}

function accountHtml(status: number, body: string, nonce: string): Response {
  return new Response(body, { status, headers: securityHeaders(nonce, {}, { account: true }) });
}

/**
 * POST /start, the one click, for someone not signed in (routeAuth takes the signed-in case first). A form post is sent
 * on to the app's setup page; the page's script asks for JSON, so it can copy the command while the click still counts.
 */
async function startApp(request: Request, url: URL, env: Env, now: Date): Promise<Response> {
  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
  // where the visitor came from (?src=, ?from= on the form's address; src/source.ts): it goes on to the setup page,
  // whose Save to an account carries it to the sign-up. Nothing is kept with the app.
  const source = querySource(request, url.searchParams);
  const came = sourceParams(source);
  const refuse = (status: number, error: string, headers: Record<string, string> = {}): Response => {
    if (wantsJson) return json(status, { ok: false, error }, headers);
    const nonce = randomBase62(22);
    return new Response(startPage(nonce, { error, source }), { status, headers: { ...securityHeaders(nonce, {}, { account: true }), ...headers } });
  };
  if (!env.DB) return refuse(503, "dashboards unavailable");
  const read = await readBody(request);
  if (!read) return refuse(400, "Something went wrong. Try again.");
  const name = sanitizeName(read.body.name);
  const again = (status: number, error: string, headers: Record<string, string> = {}): Response => {
    if (wantsJson) return json(status, { ok: false, error }, headers);
    const nonce = randomBase62(22);
    return new Response(startPage(nonce, { error, name: typeof read.body.name === "string" ? read.body.name : "", source }), { status, headers: { ...securityHeaders(nonce, {}, { account: true }), ...headers } });
  };
  const slow = await creationLimited(request, env.DB, env, now);
  if (slow) return again(429, slow, { "retry-after": "60" });
  // every link /start makes is protected: a passkey or a password (src/link-lock.ts)
  const lock = await readLock(env, env.DB, read.body, "link-register", null, now);
  if ("error" in lock) return again(400, lock.error);
  const p = await createProject(env.DB, name, now);
  await applyLock(env.DB, p.token, lock, now);
  const cookie = await linkSession(env, env.DB, p.token, now);
  const page = `/start/${p.secret}`;
  const to = `${page}${came ? `?${came}` : ""}`;
  if (wantsJson) return json(201, { url: to, copiedUrl: `${page}?copied=1${came ? `&${came}` : ""}`, token: p.token, command: setupCommand(p.token) }, { "set-cookie": cookie });
  return new Response(null, { status: 303, headers: { location: to, "cache-control": "no-store", "set-cookie": cookie } });
}

async function routeSite(request: Request, url: URL, path: string, env: Env, opts: HandleOptions): Promise<Response | null> {
  const m = request.method;
  const now = (opts.now ?? (() => new Date()))();

  if (path === "/api/projects") {
    if (m === "OPTIONS") return new Response(null, { status: 204, headers: PROJECT_CORS });
    if (m !== "POST") return json(405, { ok: false, error: "method not allowed" }, PROJECT_CORS);
    if (!env.DB) return json(503, { ok: false, error: "dashboards unavailable" }, PROJECT_CORS);
    const slow = await creationLimited(request, env.DB, env, now);
    if (slow) return json(429, { ok: false, error: slow }, { ...PROJECT_CORS, "retry-after": "60" });
    const raw = await readCapped(request, 4096);
    if (raw === null) return json(413, { ok: false, error: "body too large" }, PROJECT_CORS);
    let body: unknown = {};
    const text = new TextDecoder().decode(raw).trim();
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        return json(400, { ok: false, error: "invalid JSON" }, PROJECT_CORS);
      }
    }
    if (body === null || typeof body !== "object" || Array.isArray(body)) return json(400, { ok: false, error: "body must be a JSON object" }, PROJECT_CORS);
    const name = sanitizeName((body as Record<string, unknown>).name);
    const p = await createProject(env.DB, name, now);
    const origin = (env.DASHBOARD_ORIGIN ?? "https://genclass.dev").replace(/\/+$/, "");
    return json(201, { token: p.token, dashboardUrl: `${origin}/dashboard/${p.secret}`, name: p.name, created: p.created }, PROJECT_CORS);
  }

  // the passkey of a link /start is about to make (src/link-lock.ts)
  if (path === "/api/start/passkey") {
    if (m !== "POST") return json(405, { ok: false, error: "method not allowed" });
    if (!env.DB) return json(503, { ok: false, error: "dashboards unavailable" });
    const slow = await creationLimited(request, env.DB, env, now);
    if (slow) return json(429, { ok: false, error: slow }, { "retry-after": "60" });
    const read = await readBody(request, 4096);
    return startPasskeyOptions(request, env, env.DB, sanitizeName(read?.body.name), now);
  }

  // unlock a protected link, or protect an open one (src/link-lock.ts)
  const linkApi = /^\/api\/link\/([A-Za-z0-9]{32})\/(unlock|unlock\/passkey|lock|lock\/passkey)$/.exec(path);
  if (linkApi) {
    const p = env.DB ? await projectBySecret(env.DB, linkApi[1]!) : null;
    if (!p || !env.DB || !p.private_link) return json(404, { ok: false, error: "not found" });
    return (await routeLink(request, env, env.DB, linkApi[2]!, linkApi[1]!, p.token, p.name, now)) ?? json(404, { ok: false, error: "not found" });
  }

  // What a developer's coding agent reports about this app's problems (docs/runtime/AGENT.md section 4.5): opt-in on
  // the developer's side, authenticated by the dashboard's private link, ids, kinds, routes, verdicts and times only.
  const agentApi = /^\/api\/projects\/([^/]+)\/agent$/.exec(path);
  if (agentApi) {
    if (m !== "POST") return json(405, { ok: false, error: "method not allowed" });
    if (!env.DB || agentApi[1] === SAMPLE_SECRET) return json(404, { ok: false, error: "not found" });
    const p = await projectBySecret(env.DB, agentApi[1]!);
    if (!p) return json(404, { ok: false, error: "not found" });
    if (!(await allowed(env.SESSION_LIMIT, `agent:${p.token}`))) return json(429, { ok: false, error: "too many reports; slow down" }, { "retry-after": "60" });
    const raw = await readCapped(request, AGENT_MAX_BODY);
    if (raw === null) return json(413, { ok: false, error: "body too large" });
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(raw));
    } catch {
      return json(400, { ok: false, error: "invalid JSON" });
    }
    const r = await agentReport(env.DB, p.token, body, now);
    return "error" in r ? json(400, { ok: false, error: r.error }) : json(200, { ok: true, stored: r.stored });
  }

  // The app's funnels, and the pages that mean a win (src/wins.ts): interaction analytics', each whole at once, from
  // its dashboard (src/pages.ts).
  const funnelApi = /^\/api\/projects\/([^/]+)\/(funnels|wins)$/.exec(path);
  if (funnelApi) {
    if (m !== "PUT") return json(405, { ok: false, error: "method not allowed" });
    if (funnelApi[1] === SAMPLE_SECRET) return json(403, { ok: false, error: `the sample dashboard's ${funnelApi[2]} cannot be changed` });
    const p = env.DB ? await projectBySecret(env.DB, funnelApi[1]!) : null;
    if (!p || !env.DB) return json(404, { ok: false, error: "not found" });
    if (!(await linkUnlocked(request, env, env.DB, p.token, now))) return lockedJson();
    const access = await projectAccess(env.DB, p, env, now);
    if (!hasDashboard(access)) return json(402, { ok: false, error: lockedError(env), locked: true });
    if (!hasAnalytics(access)) return json(403, { ok: false, error: analyticsError(env), upgrade_url: upgradeUrl(env) });
    const db = env.DB;
    return funnelApi[2] === "wins" ? putWins(request, db, p.token, lookAround(db, p.token, now)) : putFunnels(request, db, p.token);
  }

  // Live Watch and recordings from a private link (src/watch.ts): the list, one recording, the live socket (a private
  // link's app has no account, so Free's rule: its recordings, no Live Watch)
  const watchLink = /^\/api\/projects\/([^/]+)\/watch(\/[^/]+)?$/.exec(path);
  if (watchLink) {
    if (watchLink[1] === SAMPLE_SECRET) return json(200, { sample: true });
    const p = env.DB ? await projectBySecret(env.DB, watchLink[1]!) : null;
    if (!p || !env.DB) return json(404, { ok: false, error: "not found" });
    if (!(await linkUnlocked(request, env, env.DB, p.token, now))) return lockedJson();
    const access = await projectAccess(env.DB, p, env, now);
    if (!hasDashboard(access)) return json(402, { ok: false, error: lockedError(env), locked: true });
    // a private link is the app's own key to its dashboard: it may delete a recording, from our own pages
    const canDelete = request.method === "DELETE" && request.headers.get("origin") === authConfig(env).origin;
    return watchApi(request, url, watchLink[2] ?? "", env, env.DB, p.token, access.plan, now, upgradeUrl(env), canDelete);
  }

  // the empty, script-free document recordings are rebuilt in (src/watch.ts framePage)
  if (path === "/dashboard-frame") return m === "GET" || m === "HEAD" ? framePage(url.searchParams.get("images") !== "0") : null;

  // whether the first page load has arrived (/start/<secret> asks every few seconds): one row, not the whole stats
  const statusApi = /^\/api\/projects\/([^/]+)\/status$/.exec(path);
  if (statusApi) {
    if (m !== "GET" && m !== "HEAD") return json(405, { ok: false, error: "method not allowed" });
    const p = env.DB && statusApi[1] !== SAMPLE_SECRET ? await projectBySecret(env.DB, statusApi[1]!) : null;
    if (!p) return json(404, { ok: false, error: "not found" });
    if (env.DB && !(await linkUnlocked(request, env, env.DB, p.token, now))) return lockedJson();
    return json(200, { lastEvent: p.last_event ?? null, firstEvent: p.first_event ?? null });
  }

  const api = /^\/api\/projects\/([^/]+)$/.exec(path);
  if (api) {
    if (m !== "GET" && m !== "HEAD") return json(405, { ok: false, error: "method not allowed" });
    if (api[1] === SAMPLE_SECRET) return json(200, sampleStats(url.searchParams.get("range"), now));
    const p = env.DB ? await projectBySecret(env.DB, api[1]!) : null;
    if (!p || !env.DB) return json(404, { ok: false, error: "not found" });
    if (!(await linkUnlocked(request, env, env.DB, p.token, now))) return lockedJson();
    const access = await projectAccess(env.DB, p, env, now);
    if (!hasDashboard(access)) return json(402, { ok: false, error: lockedError(env), locked: true });
    // a private link shows the ranges of the app's plan (Free's for an app without an account), never past 30 days,
    // unless the app pays for itself with no account (a store's Shopify plan, src/shopify/billing.ts linkRanges)
    const range = pickRange(url.searchParams.get("range"), linkRanges(access, !p.account_id));
    const s = await stats(env.DB, p, range, now);
    const seen = hasAnalytics(access) ? s : stripAnalytics(s, { plan: firstPlanWith("analytics")?.name ?? null, upgrade_url: upgradeUrl(env) });
    // a private link's app has no account, so Free's rules: its lists, up to the plan's problems a month (src/usage.ts
    // limitProblems), and the way to an account with a plan that lists them all
    const lock = problemsLock(upgradeUrl(env), countryOf(request));
    const listed = hasProblems(access) ? await limitProblems(env.DB, seen, p.token, access.plan, now, lock) : stripProblems(seen, lock);
    // how to fix each problem (the advice and the coding agent's prompt) comes with a paid plan (entitlement `prompts`)
    return json(200, hasPrompts(access) ? listed : lockPrompts(listed, problemsLock(upgradeUrl(env), countryOf(request), "prompts")));
  }

  if (path === "/start") {
    if (m === "POST") return startApp(request, url, env, now);
    if (m !== "GET" && m !== "HEAD") return null;
    const nonce = randomBase62(22);
    return accountHtml(200, startPage(nonce, { source: querySource(request, url.searchParams) }), nonce);
  }

  // what to do after the one click: the command, the agent links and whether the first page load has arrived
  const setup = /^\/start\/([A-Za-z0-9]{32})$/.exec(path);
  if (setup) {
    if (m !== "GET" && m !== "HEAD") return null;
    const p = env.DB ? await projectBySecret(env.DB, setup[1]!) : null;
    const nonce = randomBase62(22);
    if (!p) return html(404, notFoundPage(nonce), nonce);
    if (env.DB && !(await linkUnlocked(request, env, env.DB, p.token, now))) {
      return accountHtml(200, unlockPage(nonce, { secret: setup[1]!, kind: (await lockKind(env.DB, p.token))!, next: `/start/${setup[1]!}` }), nonce);
    }
    return accountHtml(
      200,
      setupPage(nonce, { token: p.token, secret: setup[1]!, lastEvent: p.last_event ?? null, runtimeReady: runtimeHasTokens(env), endpoint: ownEndpoint(env), copied: url.searchParams.get("copied") === "1", source: querySource(request, url.searchParams) }),
      nonce,
    );
  }

  // Cyber Safe's public checker (src/cyber-ui.ts): no account, nothing stored. Meant to be found (genclass.dev's sitemap
  // lists it), so it is `index, follow` at the address its canonical link names; through any other host (the worker's
  // workers.dev name) it says noindex, so a search engine never holds two copies of it, as /github does
  if (path === "/cyber-safe") {
    if (m !== "GET" && m !== "HEAD") return null;
    const nonce = randomBase62(22);
    const listed = url.origin === CYBER_SAFE_ORIGIN;
    return new Response(cyberPublicPage(nonce), { status: 200, headers: securityHeaders(nonce, { "x-robots-tag": listed ? "index, follow" : "noindex, nofollow" }) });
  }

  // the open-source parts with no account and no token (pages.ts openSourcePage): static, nothing stored
  if (path === "/start/open-source") {
    if (m !== "GET" && m !== "HEAD") return null;
    const nonce = randomBase62(22);
    return html(200, openSourcePage(nonce), nonce);
  }

  if (path === "/dashboard") {
    if (m !== "GET" && m !== "HEAD") return null;
    // on to the entry page, with where the visitor came from (src/source.ts)
    return new Response(null, { status: 302, headers: { location: withSource("/start", querySource(request, url.searchParams)), "cache-control": "no-store" } });
  }

  const dash = /^\/dashboard\/([^/]+)$/.exec(path);
  if (dash) {
    if (m !== "GET" && m !== "HEAD") return null;
    const nonce = randomBase62(22);
    const runtimeReady = runtimeHasTokens(env);
    if (dash[1] === SAMPLE_SECRET) return html(200, dashboardPage(nonce, { ...SAMPLE_PROJECT, lastEvent: new Date(now.getTime() - 180_000).toISOString() }, { runtimeReady }), nonce);
    const p = env.DB ? await projectBySecret(env.DB, dash[1]!) : null;
    if (!p || !env.DB) return html(404, notFoundPage(nonce), nonce);
    const lk = await lockKind(env.DB, p.token);
    if (lk && !(await linkUnlocked(request, env, env.DB, p.token, now))) return accountHtml(200, unlockPage(nonce, { secret: dash[1]!, kind: lk, next: `/dashboard/${dash[1]!}` }), nonce);
    // locked only while the app's plan leaves the dashboard out (none does today): sign in, add it, see the plans
    const access = await projectAccess(env.DB, p, env, now);
    if (!hasDashboard(access)) return lockedLink(request, url, env, opts, p);
    const link = { locked: !!lk };
    // the range buttons are the ones the stats answer (the app's plan, never past 30 days on a private link but for
    // a store's Shopify plan)
    const ranges = linkRanges(access, !p.account_id);
    return html(200, dashboardPage(nonce, { name: p.name, token: p.token, created: p.created, lastEvent: p.last_event }, { runtimeReady, endpoint: ownEndpoint(env), link, ranges }), nonce);
  }

  if (path.startsWith("/api/")) return json(404, { ok: false, error: "not found" });
  return null;
}
