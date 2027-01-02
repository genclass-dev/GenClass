// Forwarding (on every plan since billing/plans.json version 10; a paid feature before): each new detection an owned app reports is sent, server-side from the collector, to
// the destinations its owner turned on: Sentry (envelope API), PostHog (capture API), Datadog (logs intake), Slack
// or Discord (incoming webhooks) or any HTTPS endpoint (JSON signed with HMAC-SHA256).
//
// Invariants:
// - Only for an app whose owner's plan has the `forwarding` entitlement (checked on every batch), and only for its
//   enabled destinations. Nothing is forwarded for apps without an account.
// - A record holds the diagnosis, confidence, trigger, page route, runtime and model versions, the time and a link
//   to the app's dashboard. Never page text: the collector does not receive it unless an app opted in to situation
//   text, and even then it is not forwarded. The diagnosis, the trigger and the route are what a page posted, so anyone
//   with the app's public key can post them: they go out as plain keys and paths only (src/names.mjs), and the line a
//   person reads names the route cut to a few words.
// - The same diagnosis on the same route is forwarded at most once per UTC hour, and at most HOURLY_CAP records per
//   app per hour (forward_log). Sending runs after the collector answered (waitUntil); a failure is written to the
//   destination's last_error and never changes the collector's response.
// - Settings are stored only as AES-GCM ciphertext under the Worker secret INTEGRATIONS_KEY (32 bytes, base64), with
//   the app id and kind as additional data so a row cannot be moved to another app. Without the key nothing can be
//   saved or sent. The pages and the API show masked settings only.
// - Alerts (src/platform/alerts.ts) use the same destinations, entitlement, hourly cap and outcome columns, through
//   their own record (AlertRecord: the rule, a title, one or two plain sentences, the app and a link to the dashboard
//   view) and only to Slack and webhooks (ALERT_KINDS). A detection record is built and sent exactly as before.

import type { Env } from "./collector.js";
import type { D1Like } from "./dashboard.js";
import { kindKey, pageName, plainText, shortPage } from "./names.mjs";
import { b64url, fromB64url } from "./webauthn.js";

export const KINDS = ["sentry", "posthog", "datadog", "slack", "discord", "webhook"] as const;
export type Kind = (typeof KINDS)[number];
export const KIND_NAMES: Record<Kind, string> = { sentry: "Sentry", posthog: "PostHog", datadog: "Datadog", slack: "Slack", discord: "Discord", webhook: "Webhook" };
export const isKind = (v: unknown): v is Kind => typeof v === "string" && (KINDS as readonly string[]).includes(v);

/** Detections forwarded per app per UTC hour, at most. */
export const HOURLY_CAP = 60;
/** The platform's alerts forwarded per app, share and UTC hour, at most: besides HOURLY_CAP, never out of it. */
export const ALERTS_HOURLY = 20;
/** Jobs an app can have (platform/monitors.ts MONITORS_MAX; a test keeps them the same). */
export const JOBS_MAX = 100;
/** The alerts one job or uptime check may forward in a UTC hour; the last of them says that it is the last. */
export const SUBJECT_HOURLY = 5;
/**
 * The shares: errors (and page speed), jobs the app has had for a day, jobs it has not, uptime checks. An app's key is
 * public, so anyone can make errors and check-ins up, names of jobs too; what is counted apart cannot use up what an
 * outage or a job that has run for weeks needs.
 */
export type AlertShare = "error" | "job" | "newjob" | "uptime";
/** Distinct records one batch may forward (bounds outgoing requests per batch). */
const PER_BATCH = 20;
const TIMEOUT_MS = 8000;

export const DATADOG_SITES = ["datadoghq.com", "us3.datadoghq.com", "us5.datadoghq.com", "datadoghq.eu", "ap1.datadoghq.com", "ap2.datadoghq.com", "ddog-gov.com"];
export const POSTHOG_HOSTS = ["https://us.i.posthog.com", "https://eu.i.posthog.com"];

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

// --------------------------------------------------------------------------------------------- encryption

const keyCache = new Map<string, Promise<CryptoKey>>();

/** The AES-GCM key from INTEGRATIONS_KEY (32 bytes, base64 or base64url), or null when unset or malformed. */
export async function integrationsKey(env: Env): Promise<CryptoKey | null> {
  const raw = (env.INTEGRATIONS_KEY ?? "").trim();
  if (!raw) return null;
  let bytes: Uint8Array;
  try {
    bytes = fromB64url(raw.replace(/\+/g, "-").replace(/\//g, "_"), "INTEGRATIONS_KEY");
  } catch {
    return null;
  }
  if (bytes.length !== 32) return null;
  let k = keyCache.get(raw);
  if (!k) {
    k = crypto.subtle.importKey("raw", bytes as BufferSource, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    keyCache.set(raw, k);
  }
  return k;
}

const aadOf = (projectId: string, kind: Kind): Uint8Array => new TextEncoder().encode(`genclass-integration:${projectId}:${kind}`);

/** Encrypt settings: "v1.<iv>.<ciphertext>" (base64url). Throws when INTEGRATIONS_KEY is missing. */
export async function sealConfig(env: Env, projectId: string, kind: Kind, config: Record<string, unknown>): Promise<string> {
  const key = await integrationsKey(env);
  if (!key) throw new Error("INTEGRATIONS_KEY is not set");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aadOf(projectId, kind) as BufferSource }, key, new TextEncoder().encode(JSON.stringify(config)));
  return `v1.${b64url(iv)}.${b64url(ct)}`;
}

/** Decrypt settings, or null (no key, another key, another row, or tampered). */
export async function openConfig(env: Env, projectId: string, kind: Kind, sealed: string): Promise<Record<string, unknown> | null> {
  const key = await integrationsKey(env);
  const m = /^v1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]+)$/.exec(sealed);
  if (!key || !m) return null;
  try {
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64url(m[1]) as BufferSource, additionalData: aadOf(projectId, kind) as BufferSource }, key, fromB64url(m[2]) as BufferSource);
    const v: unknown = JSON.parse(new TextDecoder().decode(pt));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// --------------------------------------------------------------------------------------------- settings

const str = (v: unknown, max = 2048): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Hosts forwarding never sends to: GenClass's own (the collector would be posting to itself) and Workers' default domain. */
const OWN_HOSTS = ["genclass.dev", "workers.dev"];
const under = (h: string, base: string): boolean => h === base || h.endsWith(`.${base}`);

/**
 * An https URL on a public host name on the default port, else null: no credentials, no IP literal, no localhost or
 * internal names, no trailing dot, and not GenClass itself (genclass.dev, *.workers.dev, or the `own` hosts).
 */
export function publicHttpsUrl(v: unknown, own: string[] = []): URL | null {
  const s = str(v);
  if (!s) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  const h = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.username || u.password || u.port || !h.includes(".") || h.endsWith(".")) return null;
  if (/^[\d.]+$/.test(h) || h.startsWith("[") || h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return null;
  if ([...OWN_HOSTS, ...own].some((b) => b && under(h, b.toLowerCase()))) return null;
  return u;
}

export interface SentryDsn {
  key: string;
  envelope: string;
}

/**
 * https://<public key>@<host>[/<path>]/<project id> -> the envelope endpoint, or null. The host must be Sentry's
 * (sentry.io or a name under it, such as o1.ingest.us.sentry.io) on the default port.
 */
export function parseSentryDsn(v: unknown): SentryDsn | null {
  const s = str(v);
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || !/^[A-Za-z0-9]{8,64}$/.test(u.username) || u.password || u.port || !under(u.hostname.toLowerCase(), "sentry.io")) return null;
  const parts = u.pathname.split("/").filter(Boolean);
  const project = parts.pop();
  if (!project || !/^\d{1,20}$/.test(project)) return null;
  const prefix = parts.length ? `/${parts.join("/")}` : "";
  return { key: u.username, envelope: `https://${u.host}${prefix}/api/${project}/envelope/` };
}

/**
 * Check and normalise the settings typed for a destination. Returns the settings to store, or an error for the person.
 * A webhook gets a new signing secret unless `keep` holds the current one (re-saving the URL keeps the secret). `own`:
 * this server's host names, never accepted as a destination.
 */
export function checkConfig(kind: Kind, body: Record<string, unknown>, keep?: Record<string, unknown> | null, own: string[] = []): { config: Record<string, unknown> } | { error: string } {
  switch (kind) {
    case "sentry": {
      const dsn = str(body.dsn);
      if (!parseSentryDsn(dsn)) return { error: "paste the DSN from Sentry's Client Keys page, like https://abc123@o1.ingest.sentry.io/456 (a sentry.io address)" };
      return { config: { dsn } };
    }
    case "posthog": {
      const key = str(body.key, 200);
      if (!/^[A-Za-z0-9_-]{10,100}$/.test(key)) return { error: "paste the project API key from PostHog's project settings (it starts with phc_)" };
      const host = str(body.host) || POSTHOG_HOSTS[0]!;
      const u = POSTHOG_HOSTS.includes(host) ? new URL(host) : publicHttpsUrl(host, own);
      if (!u) return { error: "the PostHog host must be https://us.i.posthog.com, https://eu.i.posthog.com or your own https address" };
      return { config: { key, host: u.origin } };
    }
    case "datadog": {
      const apiKey = str(body.api_key, 100);
      if (!/^[a-f0-9]{32}$/.test(apiKey)) return { error: "paste a Datadog API key (32 hex characters, from Organization Settings, API Keys)" };
      const site = str(body.site, 40) || DATADOG_SITES[0]!;
      if (!DATADOG_SITES.includes(site)) return { error: `the Datadog site must be one of ${DATADOG_SITES.join(", ")}` };
      return { config: { api_key: apiKey, site } };
    }
    case "slack": {
      const u = publicHttpsUrl(body.url);
      if (!u || !/^hooks\.slack(-gov)?\.com$/.test(u.hostname) || !u.pathname.startsWith("/services/")) {
        return { error: "paste a Slack incoming webhook URL, like https://hooks.slack.com/services/T000/B000/XXXX" };
      }
      return { config: { url: u.toString() } };
    }
    case "discord": {
      const u = publicHttpsUrl(body.url);
      if (!u || !/^(?:(?:ptb|canary)\.)?discord(?:app)?\.com$/.test(u.hostname) || !/^\/api\/webhooks\/\d{5,25}\/[\w-]{20,120}\/?$/.test(u.pathname)) {
        return { error: "paste a Discord webhook URL, like https://discord.com/api/webhooks/1234567890/XXXX (Channel settings, Integrations, Webhooks)" };
      }
      return { config: { url: `https://discord.com${u.pathname.replace(/\/$/, "")}` } };
    }
    case "webhook": {
      const u = publicHttpsUrl(body.url, own);
      if (!u) return { error: "the webhook URL must be https on a public host name, on the default port, and not on genclass.dev" };
      const secret = typeof keep?.secret === "string" && body.rotate !== true ? keep.secret : `gcw_${b64url(crypto.getRandomValues(new Uint8Array(32)))}`;
      return { config: { url: u.toString(), secret } };
    }
  }
}

/** What the page may show about stored settings: never a full key, URL path or secret. */
export function maskConfig(kind: Kind, c: Record<string, unknown> | null): string {
  if (!c) return "settings unreadable; save them again";
  const tail = (s: unknown, n = 4) => (typeof s === "string" && s.length > n ? `...${s.slice(-n)}` : "...");
  try {
    switch (kind) {
      case "sentry": {
        const u = new URL(String(c.dsn));
        return `${u.host}, project ${u.pathname.split("/").filter(Boolean).pop()}`;
      }
      case "posthog":
        return `${new URL(String(c.host)).host}, key ${String(c.key).slice(0, 4)}${tail(c.key)}`;
      case "datadog":
        return `${c.site}, key ${tail(c.api_key)}`;
      case "slack":
        return `hooks.slack.com, webhook ${tail(c.url, 6)}`;
      case "discord":
        return `discord.com, webhook ${tail(c.url, 6)}`;
      case "webhook": {
        const u = new URL(String(c.url));
        return `${u.host}${u.pathname.length > 1 ? "/..." : ""}`;
      }
    }
  } catch {
    return "settings unreadable; save them again";
  }
}

// --------------------------------------------------------------------------------------------- records

export interface DetectionRecord {
  diagnosis: string;
  confidence: number | null;
  trigger: string | null;
  route: string | null;
  runtime: string;
  model: string | null;
  time: string;
  app: string;
  app_id: string;
  dashboard: string;
  test?: true;
}

interface BatchLike {
  runtime: string;
  model: string | null;
  events: Record<string, unknown>[];
}

const short = (v: unknown, max = 120): string | null => (typeof v === "string" && v.trim() ? [...v.trim()].slice(0, max).join("") : null);

/**
 * One record per likely detection in the batch (a `detect` event without tier "possible"), with the route from its
 * decision record. Exported for tests.
 */
export function detectionRecords(batch: BatchLike, app: { id: string; name: string; dashboard: string }, time: string): DetectionRecord[] {
  const decisions = new Map<string, Record<string, unknown>>();
  for (const e of batch.events) if (e.t === "decision" && typeof e.id === "string") decisions.set(e.id, e);
  const out: DetectionRecord[] = [];
  for (const e of batch.events) {
    if (e.t !== "detect" || e.tier === "possible") continue;
    const d = typeof e.decision === "string" ? decisions.get(e.decision) : undefined;
    const p = typeof e.p === "number" && Number.isFinite(e.p) ? Math.round(e.p * 1000) / 1000 : null;
    const trigger = short(e.trigger, 64), route = short(d?.route ?? e.route);
    out.push({
      diagnosis: kindKey(short(e.diagnosis, 64)),
      confidence: p,
      trigger: trigger && kindKey(trigger),
      route: route && pageName(route),
      runtime: plainText(short(batch.runtime, 40)) || "unknown",
      model: plainText(short(batch.model, 80)) || null,
      time,
      app: app.name,
      app_id: app.id,
      dashboard: app.dashboard,
    });
  }
  return out;
}

const signature = (r: DetectionRecord): string => `${r.diagnosis}\t${r.route ?? ""}`;
/** The page as a person reads it in a message; the record's own field holds it whole. */
const pageOf = (r: DetectionRecord): string => (r.route ? shortPage(r.route) : "an unknown page");
const headline = (r: DetectionRecord): string =>
  `GenClass found ${r.diagnosis} on ${pageOf(r)} in ${r.app}${r.confidence === null ? "" : ` (confidence ${r.confidence})`}`;

// --------------------------------------------------------------------------------------------- senders

async function hmacHex(secret: string, text: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The signature header a webhook receiver checks: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">. */
export async function webhookSignature(secret: string, body: string, nowSec: number): Promise<string> {
  return `t=${nowSec},v1=${await hmacHex(secret, `${nowSec}.${body}`)}`;
}

const slackEscape = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Text in a Discord message as it is: no formatting, link or mention of its own. */
const discordEscape = (s: string): string => s.replace(/[\\`*_~|<>[\]()#@:]/g, "\\$&");
const hex32 = (): string => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** The request for one record to one destination (exported for tests). */
export async function buildRequest(kind: Kind, c: Record<string, unknown>, r: DetectionRecord, now: Date): Promise<{ url: string; init: RequestInit }> {
  const json = { "content-type": "application/json", "user-agent": "genclass-forwarder/1 (+https://genclass.dev)" };
  switch (kind) {
    case "sentry": {
      const dsn = parseSentryDsn(c.dsn);
      if (!dsn) throw new Error("the Sentry DSN is not valid");
      const id = hex32();
      const event = {
        event_id: id,
        timestamp: Date.parse(r.time) / 1000,
        platform: "other",
        level: "warning",
        logger: "genclass",
        message: { formatted: headline(r) },
        tags: { "genclass.diagnosis": r.diagnosis, "genclass.trigger": r.trigger ?? "", "genclass.route": r.route ?? "", "genclass.runtime": r.runtime, "genclass.model": r.model ?? "" },
        extra: { confidence: r.confidence, dashboard: r.dashboard, app: r.app, ...(r.test ? { test: true } : {}) },
        fingerprint: ["genclass", r.diagnosis, r.route ?? ""],
      };
      const body = `${JSON.stringify({ event_id: id, sent_at: now.toISOString() })}\n${JSON.stringify({ type: "event", content_type: "application/json" })}\n${JSON.stringify(event)}\n`;
      return {
        url: dsn.envelope,
        init: {
          method: "POST",
          headers: { "content-type": "application/x-sentry-envelope", "user-agent": json["user-agent"], "x-sentry-auth": `Sentry sentry_version=7, sentry_client=genclass-forwarder/1, sentry_key=${dsn.key}` },
          body,
        },
      };
    }
    case "posthog":
      return {
        url: `${String(c.host)}/capture/`,
        init: {
          method: "POST",
          headers: json,
          body: JSON.stringify({
            api_key: c.key,
            event: "genclass detection",
            distinct_id: `genclass:${r.app_id}`,
            timestamp: r.time,
            properties: { ...r, $process_person_profile: false },
          }),
        },
      };
    case "datadog": {
      const tag = (k: string, v: string | null) => (v ? `${k}:${v.replace(/[,\s]+/g, "_").slice(0, 150)}` : null);
      return {
        url: `https://http-intake.logs.${String(c.site)}/api/v2/logs`,
        init: {
          method: "POST",
          headers: { ...json, "dd-api-key": String(c.api_key) },
          body: JSON.stringify([
            {
              ddsource: "genclass",
              service: "genclass",
              status: "warning",
              ddtags: [tag("diagnosis", r.diagnosis), tag("route", r.route), tag("app", r.app_id), tag("runtime", r.runtime)].filter(Boolean).join(","),
              message: headline(r),
              genclass: r,
            },
          ]),
        },
      };
    }
    case "slack":
      return {
        url: String(c.url),
        init: {
          method: "POST",
          headers: json,
          body: JSON.stringify({
            text: `${r.test ? "[test] " : ""}GenClass found *${slackEscape(r.diagnosis)}* on \`${slackEscape(pageOf(r))}\` in ${slackEscape(r.app)}${r.confidence === null ? "" : ` (confidence ${r.confidence})`}. <${r.dashboard}|Open the dashboard>`,
          }),
        },
      };
    case "discord":
      return {
        url: String(c.url),
        init: {
          method: "POST",
          headers: json,
          // no mention in a name from the page can ring anyone: allowed_mentions names none
          body: JSON.stringify({
            username: "GenClass",
            content: `${r.test ? "[test] " : ""}GenClass found **${discordEscape(r.diagnosis)}** on ${discordEscape(pageOf(r))} in ${discordEscape(r.app)}${r.confidence === null ? "" : ` (confidence ${r.confidence})`}. [Open the dashboard](<${r.dashboard}>)`,
            allowed_mentions: { parse: [] },
          }),
        },
      };
    case "webhook": {
      const body = JSON.stringify({ type: r.test ? "genclass.test" : "genclass.detection", ...r });
      return {
        url: String(c.url),
        init: {
          method: "POST",
          headers: { ...json, "x-genclass-event": r.test ? "test" : "detection", "x-genclass-signature": await webhookSignature(String(c.secret), body, Math.floor(now.getTime() / 1000)) },
          body,
        },
      };
    }
  }
}

/** Send one record. Resolves on a 2xx answer; otherwise throws an Error whose message is safe to show the owner. */
export async function send(kind: Kind, c: Record<string, unknown>, r: DetectionRecord, now: Date, f: Fetch): Promise<void> {
  return post(kind, await buildRequest(kind, c, r, now), f);
}

/** A link its owner sends to their own Slack or Discord channel (src/share.ts): what it shows, and where it is. */
export async function sendLink(env: Env, projectId: string, row: Pick<IntegrationRow, "kind" | "config">, l: { title: string; app: string; url: string }, f: Fetch): Promise<string | null> {
  if (row.kind !== "slack" && row.kind !== "discord") return `${KIND_NAMES[row.kind]} takes no links`;
  const c = await openConfig(env, projectId, row.kind, row.config);
  if (!c) return "the saved settings cannot be read on this server; save them again";
  const body =
    row.kind === "slack"
      ? { text: `*${slackEscape(l.title)}* in ${slackEscape(l.app)}. <${l.url}|Watch it>` }
      : { username: "GenClass", content: `**${discordEscape(l.title)}** in ${discordEscape(l.app)}. ${l.url}`, allowed_mentions: { parse: [] } };
  try {
    await post(row.kind, { url: String(c.url), init: { method: "POST", headers: { "content-type": "application/json", "user-agent": "genclass-forwarder/1 (+https://genclass.dev)" }, body: JSON.stringify(body) } }, f);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : "sending failed";
  }
}

/** One request to a destination. Resolves on a 2xx answer; otherwise throws an Error whose message is safe to show the owner. */
async function post(kind: Kind, { url, init }: { url: string; init: RequestInit }, f: Fetch): Promise<void> {
  let res: Response;
  try {
    res = await f(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new Error(`${KIND_NAMES[kind]} did not answer within ${TIMEOUT_MS / 1000} s`);
  }
  try {
    await res.body?.cancel();
  } catch {
    /* ignore */
  }
  if (res.status < 200 || res.status > 299) throw new Error(`${KIND_NAMES[kind]} answered HTTP ${res.status}`);
}

// --------------------------------------------------------------------------------------------- per batch

export interface IntegrationRow {
  kind: Kind;
  config: string;
  enabled: number;
  created: string;
  last_sent: string | null;
  last_error: string | null;
}

export async function integrationRows(db: D1Like, projectId: string): Promise<IntegrationRow[]> {
  const r = await db.prepare("SELECT kind, config, enabled, created, last_sent, last_error FROM integrations WHERE project_id = ? ORDER BY kind").bind(projectId).all<IntegrationRow>();
  return (r.results ?? []).filter((x) => isKind(x.kind));
}

/** Send to one stored destination and record the outcome on its row. Returns the error text, or null on success. */
export async function deliver(env: Env, db: D1Like, projectId: string, row: Pick<IntegrationRow, "kind" | "config">, r: DetectionRecord, now: Date, f: Fetch): Promise<string | null> {
  return deliverWith(env, db, projectId, row, now, (c) => send(row.kind, c, r, now, f));
}

/** Open a destination's settings, run `go` with them, and record the outcome on its row (last_sent or last_error). */
async function deliverWith(env: Env, db: D1Like, projectId: string, row: Pick<IntegrationRow, "kind" | "config">, now: Date, go: (c: Record<string, unknown>) => Promise<void>): Promise<string | null> {
  let error: string | null = null;
  const c = await openConfig(env, projectId, row.kind, row.config);
  if (!c) error = "the saved settings cannot be read on this server; save them again";
  else {
    try {
      await go(c);
    } catch (e) {
      error = e instanceof Error ? e.message : "sending failed";
    }
  }
  const at = now.toISOString();
  try {
    if (error) await db.prepare("UPDATE integrations SET last_error = ? WHERE project_id = ? AND kind = ?").bind(`${error} (${at.slice(0, 16).replace("T", " ")} UTC)`, projectId, row.kind).run();
    else await db.prepare("UPDATE integrations SET last_sent = ?, last_error = NULL WHERE project_id = ? AND kind = ?").bind(at, projectId, row.kind).run();
  } catch {
    /* best effort */
  }
  return error;
}

/** One record of an app's hourly cap: a row of forward_log for (app, signature, hour) while the hour has fewer than the cap. An alert's rows have a cap of their own (CLAIM_ALERT). */
const CLAIM =
  "INSERT INTO forward_log (project_id, signature, hour) SELECT ?1, ?2, ?3 " +
  "WHERE (SELECT COUNT(*) FROM forward_log WHERE project_id = ?1 AND hour = ?3 AND substr(signature, 1, 6) <> 'alert:') < ?4 ON CONFLICT DO NOTHING RETURNING signature";
/** The same for an alert: ?5 is how its share's signatures begin. */
const CLAIM_ALERT =
  "INSERT INTO forward_log (project_id, signature, hour) SELECT ?1, ?2, ?3 " +
  "WHERE (SELECT COUNT(*) FROM forward_log WHERE project_id = ?1 AND hour = ?3 AND substr(signature, 1, length(?5)) = ?5) < ?4 ON CONFLICT DO NOTHING RETURNING signature";

/**
 * Forward a batch's new detections for one app (already known to be on a plan with forwarding). Dedupe and the hourly
 * cap are claimed in forward_log before anything is sent, so concurrent batches never send the same record twice.
 */
export async function forwardBatch(
  env: Env,
  db: D1Like,
  app: { id: string; name: string; dashboard: string },
  batch: BatchLike,
  now: Date,
  f: Fetch,
): Promise<number> {
  const records = detectionRecords(batch, app, now.toISOString());
  if (!records.length) return 0;
  const rows = (await integrationRows(db, app.id)).filter((x) => x.enabled);
  if (!rows.length) return 0;
  const unique = new Map<string, DetectionRecord>();
  for (const r of records) if (!unique.has(signature(r))) unique.set(signature(r), r);
  const hour = now.toISOString().slice(0, 13);
  const picked: DetectionRecord[] = [];
  for (const [sig, r] of unique) {
    if (picked.length >= PER_BATCH) break;
    const got = await db.prepare(CLAIM).bind(app.id, sig, hour, HOURLY_CAP).first();
    if (got) picked.push(r);
  }
  for (const r of picked) await Promise.allSettled(rows.map((row) => deliver(env, db, app.id, row, r, now, f)));
  return picked.length;
}

/**
 * Claim one record of the app's hourly forwarding cap for a "Send test" (false: the cap is used up this hour), so test
 * sends cannot be used to post to an address faster than forwarding itself would.
 */
export async function claimTestSend(db: D1Like, projectId: string, now: Date): Promise<boolean> {
  const got = await db.prepare(CLAIM).bind(projectId, `test\t${b64url(crypto.getRandomValues(new Uint8Array(9)))}`, now.toISOString().slice(0, 13), HOURLY_CAP).first();
  return !!got;
}

// --------------------------------------------------------------------------------------------- alerts

/** The destinations an alert goes to (src/platform/alerts.ts): a chat message and a signed webhook. */
export const ALERT_KINDS = ["slack", "webhook"] as const satisfies readonly Kind[];
export type AlertKind = (typeof ALERT_KINDS)[number];
export const isAlertKind = (v: unknown): v is AlertKind => typeof v === "string" && (ALERT_KINDS as readonly string[]).includes(v);

/**
 * One alert of the platform's alert engine as a destination receives it. Never a key, an e-mail address, a stack, an
 * error's message or anything about a person using the app: the engine writes `title` and `detail` from what the
 * app's dashboard shows (an error's type and place, a job's or check's name, counts, release names).
 */
export interface AlertRecord {
  /** The rule's id: issue.new, issue.regressed, issue.spike, job.failed, job.missed, job.timed-out, job.recovered, uptime.down, uptime.up, perf.regression. */
  rule: string;
  title: string;
  /** One or two plain sentences. */
  detail: string;
  app: string;
  app_id: string;
  /** The dashboard view it is about (https). */
  link: string;
  /** ISO time the collector saw it. */
  time: string;
}

/**
 * The request for one alert to one destination (exported for tests). Slack: one line of text with the link. Webhook:
 * JSON `{ type: "genclass.alert", ...record }`, header `x-genclass-event: alert`, signed as detections are.
 */
export async function alertRequest(kind: AlertKind, c: Record<string, unknown>, r: AlertRecord, now: Date): Promise<{ url: string; init: RequestInit }> {
  const json = { "content-type": "application/json", "user-agent": "genclass-forwarder/1 (+https://genclass.dev)" };
  if (kind === "slack") {
    return {
      url: String(c.url),
      init: { method: "POST", headers: json, body: JSON.stringify({ text: `*${slackEscape(r.title)}* in ${slackEscape(r.app)}. ${slackEscape(r.detail)} <${slackEscape(r.link)}|Open the dashboard>` }) },
    };
  }
  const body = JSON.stringify({ type: "genclass.alert", ...r });
  return {
    url: String(c.url),
    init: { method: "POST", headers: { ...json, "x-genclass-event": "alert", "x-genclass-signature": await webhookSignature(String(c.secret), body, Math.floor(now.getTime() / 1000)) }, body },
  };
}

/**
 * Claim one record of a share's hour (ALERTS_HOURLY) for an alert. A job's first two messages of the hour may go past it,
 * as far as an app can have jobs: that it failed and that it recovered, however many others did. "ok"; "last" when it is the SUBJECT_HOURLY-th
 * about this job or uptime check in the hour; "quiet" when those are used up; "full" when the share is. `unique` tells
 * two alerts of one subject apart: dedupe is the alert engine's own (platform_alerts).
 */
export async function claimAlertSend(db: D1Like, projectId: string, share: AlertShare, subject: string, unique: string, now: Date): Promise<"ok" | "last" | "quiet" | "full"> {
  const hour = now.toISOString().slice(0, 13);
  const of = `alert:${share}\t`;
  const about = `${of}${subject}`.slice(0, 200) + "\t";
  let n = 0;
  if (share !== "error") {
    n = Number((await db.prepare("SELECT COUNT(*) AS n FROM forward_log WHERE project_id = ?1 AND hour = ?2 AND substr(signature, 1, length(?3)) = ?3").bind(projectId, hour, about).first<{ n: number }>())?.n) || 0;
    if (n >= SUBJECT_HOURLY) return "quiet";
  }
  const most = share === "job" && n < 2 ? ALERTS_HOURLY + 2 * JOBS_MAX : ALERTS_HOURLY;
  const got = await db.prepare(CLAIM_ALERT).bind(projectId, `${about}${unique}`.slice(0, 300), hour, most, of).first();
  return !got ? "full" : n === SUBJECT_HOURLY - 1 ? "last" : "ok";
}

/** Says on the app's Slack and webhook destinations that a share's hour is used up, where a failed send is said. Never throws. */
export async function noteHeldBack(db: D1Like, projectId: string, share: AlertShare, now: Date): Promise<void> {
  const what = { error: "error", job: "job", newjob: "new job", uptime: "uptime" }[share];
  await db
    .prepare("UPDATE integrations SET last_error = ?1 WHERE project_id = ?2 AND enabled = 1 AND kind IN ('slack', 'webhook')")
    .bind(`held back: an app's ${what} alerts are ${ALERTS_HOURLY} an hour at most (${now.toISOString().slice(0, 16).replace("T", " ")} UTC)`, projectId)
    .run()
    .catch(() => undefined);
}

/** Send one alert to one stored destination and record the outcome on its row. Returns the error text, or null on success. */
export async function deliverAlert(env: Env, db: D1Like, projectId: string, row: { kind: AlertKind; config: string }, r: AlertRecord, now: Date, f: Fetch): Promise<string | null> {
  return deliverWith(env, db, projectId, row, now, async (c) => post(row.kind, await alertRequest(row.kind, c, r, now), f));
}

/** The record "Send test" sends. */
export function testRecord(app: { id: string; name: string; dashboard: string }, now: Date): DetectionRecord {
  return {
    diagnosis: "duplicate",
    confidence: 0.99,
    trigger: "test",
    route: "/genclass-test",
    runtime: "test",
    model: null,
    time: now.toISOString(),
    app: app.name,
    app_id: app.id,
    dashboard: app.dashboard,
    test: true,
  };
}
