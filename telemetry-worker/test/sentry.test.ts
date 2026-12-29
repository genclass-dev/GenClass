// Errors from apps with no web page, through their Sentry SDK (src/sentry.ts; POST /api/<number>/envelope/): what an
// SDK sends is accepted as it sends it, only errors and messages are read, only their type, message, place and frames
// are kept, they are counted for the app whose project key the DSN names, and its dashboard lists them.
import { platformRetention } from "../src/platform/lifecycle.js";
import { beforeEach, describe, expect, it } from "vitest";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { Window } from "happy-dom";
import { handle, type Env } from "../src/collector.js";
import { createProject, ERROR_KINDS, projectBySecret, resetTokenCache, retention, stats, stripProblems, type Stats } from "../src/dashboard.js";
import { dashboardPage, type DashboardOptions } from "../src/pages.js";
import { problemsLock } from "../src/plans.js";
import { ERROR_MESSAGE_MAX, ERROR_PLACE_MAX, ERROR_TYPE_MAX, errorEvent, errorRow, inflate, parseEnvelope, scrub, scrubName, SENTRY_MAX_BODY, SENTRY_MAX_DECODED, SENTRY_MAX_EVENT, SENTRY_MAX_ITEMS, type Frame } from "../src/sentry.js";
import { call, createApp, signedIn } from "./account-helpers.js";
import { d1 } from "./d1.js";

const NOW = new Date("2026-11-29T12:00:00Z");
const EVENT_ID = "9ec79c33ec9942ab8353589fcb2e04dc";
const enc = new TextEncoder();
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
/** A signed token as an identity provider issues it: three parts, the first two JSON. */
const JWT = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ sub: "user-17", exp: 1900000000 })}.c2lnbmF0dXJl`;
const HUGE_JWT = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ sub: "user-17", groups: Array.from({ length: 40 }, (_, i) => `group-${i}-${"g".repeat(12)}`) })}.${"s".repeat(342)}`;
/** A frame's file whose host is 2,000 characters long and not ASCII. */
const IDN_FILE = `http://${Array.from({ length: 1200 }, (_, i) => String.fromCodePoint(0x4e00 + i)).join("")}${"㌖".repeat(788)}/a.js`;
const LONG_JWT = `${b64({ alg: "RS256", typ: "JWT", kid: "k".repeat(40) })}.${b64({ sub: "user-17", email: "marco@example.com", groups: ["a".repeat(60), "b".repeat(60)], exp: 1900000000 })}.${"s".repeat(86)}`;

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

/** An envelope as sentry-python writes it (envelope.py): a header line, then per item a header with `length`, the payload, a line break. */
function envelope(header: Record<string, unknown>, items: [Record<string, unknown>, Uint8Array | Record<string, unknown>][]): Uint8Array {
  const parts = [enc.encode(JSON.stringify(header) + "\n")];
  for (const [h, p] of items) {
    const bytes = p instanceof Uint8Array ? p : enc.encode(JSON.stringify(p));
    parts.push(enc.encode(JSON.stringify({ ...h, length: bytes.byteLength }) + "\n"), bytes, enc.encode("\n"));
  }
  return concat(parts);
}

/**
 * An uncaught error in a desktop app as sentry-python 2.x reports it: a chain of two exceptions (the cause first), with
 * everything an SDK adds by default that must never be kept (local variables, source lines, absolute paths, the user,
 * the request, breadcrumbs, the machine's name, tags, extra data, contexts, installed modules).
 */
function pythonEvent(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    event_id: EVENT_ID,
    timestamp: "2026-11-29T11:59:58.120000Z",
    platform: "python",
    level: "error",
    server_name: "Marcos-MacBook-Pro.local",
    release: "diario@0.3.1",
    environment: "production",
    sdk: { name: "sentry.python", version: "2.19.0", packages: [{ name: "pypi:sentry-sdk", version: "2.19.0" }], integrations: ["excepthook", "logging", "threading"] },
    user: { id: "user-17", email: "marco@example.com", ip_address: "203.0.113.7" },
    request: { url: "https://mail.example.com/inbox/42?token=SECRETTOKEN", headers: { Cookie: "session=SECRETCOOKIE" } },
    breadcrumbs: { values: [{ category: "ui", message: "SECRET breadcrumb: opened the note about salary", timestamp: 1 }] },
    extra: { note_text: "SECRET NOTE TEXT" },
    tags: { plan: "SECRETTAG" },
    contexts: { runtime: { name: "CPython", version: "3.12.4" }, os: { name: "macOS", version: "26.1" } },
    modules: { pyside6: "6.8.0", "sentry-sdk": "2.19.0" },
    exception: {
      values: [
        {
          type: "KeyError",
          value: "'summary'",
          module: null,
          mechanism: { type: "chained", handled: false, source: "__context__" },
          stacktrace: {
            frames: [{ filename: "diario/ai/client.py", abs_path: "/Users/marco/dev/diario/diario/ai/client.py", function: "parse", module: "diario.ai.client", lineno: 88, in_app: true, vars: { reply: "'SECRET MODEL REPLY'" } }],
          },
        },
        {
          type: "RuntimeError",
          value: "could not summarize /Users/marco/Notes/taxes.md for marco@example.com via https://api.example.com/v1/chat?key=SECRETKEY",
          module: "diario.ai",
          mechanism: { type: "excepthook", handled: false },
          stacktrace: {
            frames: [
              { filename: "PySide6/QtCore.py", abs_path: "/Users/marco/dev/diario/.venv/lib/python3.12/site-packages/PySide6/QtCore.py", function: "exec", module: "PySide6.QtCore", lineno: 12, in_app: false },
              {
                filename: "diario/ui/bubble.py",
                abs_path: "/Users/marco/dev/diario/diario/ui/bubble.py",
                function: "on_click",
                module: "diario.ui.bubble",
                lineno: 41,
                in_app: true,
                context_line: "    text = SECRET_SOURCE_LINE()",
                pre_context: ["SECRET PRE LINE"],
                post_context: ["SECRET POST LINE"],
                vars: { email_body: "'SECRET EMAIL BODY'" },
              },
              { filename: "diario/ai/summarize.py", abs_path: "/Users/marco/dev/diario/diario/ai/summarize.py", function: "summarize", module: "diario.ai.summarize", lineno: 17, in_app: true, vars: { api_key: "'SECRETKEY'" } },
            ],
          },
        },
      ],
    },
    ...over,
  };
}

const sdkHeader = { event_id: EVENT_ID, sent_at: "2026-11-29T11:59:58.130000Z", sdk: { name: "sentry.python", version: "2.19.0" }, trace: { trace_id: "0".repeat(32) } };
/** One error in an envelope, as the SDK sends it. */
const oneError = (event: Record<string, unknown> = pythonEvent(), header: Record<string, unknown> = sdkHeader) => envelope(header, [[{ type: "event", content_type: "application/json" }, event]]);

/** The headers sentry-python sends (transport.py): its auth header names the DSN's key. */
const sdkHeaders = (key: string, more: Record<string, string> = {}): Record<string, string> => ({
  "content-type": "application/x-sentry-envelope",
  "user-agent": "sentry.python/2.19.0",
  "x-sentry-auth": `Sentry sentry_key=${key}, sentry_version=7, sentry_client=sentry.python/2.19.0`,
  ...more,
});

async function world(over: Partial<Env> = {}) {
  const sql = d1();
  const puts: string[] = [];
  const env: Env = { BUCKET: { async put(key: string) { puts.push(key); } }, DB: sql.api, ...over };
  const p = await createProject(sql.api, "Diario", new Date("2026-11-20T00:00:00Z"));
  let n = 0;
  /** POST as an SDK does; `gz` compresses the body and says so. */
  const send = (body: Uint8Array | string, headers: Record<string, string> = sdkHeaders(p.token), o: { path?: string; now?: Date; ip?: string } = {}) => {
    const r = new Request(`https://genclass.dev${o.path ?? "/api/1/envelope/"}`, { method: "POST", body, headers });
    if (o.ip) r.headers.set("cf-connecting-ip", o.ip);
    return handle(r, env, { now: () => o.now ?? NOW, uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}` });
  };
  const gz = (body: Uint8Array, headers: Record<string, string> = sdkHeaders(p.token)) => send(gzipSync(body), { ...headers, "content-encoding": "gzip" });
  const errors = () => sql.rows("SELECT * FROM errors ORDER BY last_seen, type, place");
  // without the rows that count the others (src/rows.ts)
  const counters = () => Object.fromEntries(sql.rows("SELECT metric, key, count FROM daily WHERE token = ? AND metric NOT LIKE '#%' ORDER BY metric, key", p.token).map((r) => [`${r.metric}|${r.key}`, r.count]));
  const project = async () => (await projectBySecret(sql.api, p.secret))!;
  /** Every row of every table, as text: what the database holds. */
  const everything = () =>
    sql
      .rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .map((t) => JSON.stringify(sql.rows(`SELECT * FROM "${String(t.name)}"`)))
      .join("\n");
  return { sql, env, p, puts, send, gz, errors, counters, project, everything };
}

beforeEach(() => resetTokenCache());

describe("errors through a Sentry SDK: POST /api/<number>/envelope/ (src/sentry.ts)", () => {
  it("what sentry-python sends (gzip, X-Sentry-Auth) is answered as an SDK expects and kept as one kind of error: type, message, place, frames", async () => {
    const w = await world();
    const res = await w.gz(oneError());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: EVENT_ID });
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(w.errors()).toEqual([
      {
        token: w.p.token,
        // the last of the chain is the error the app ended with; the place is the app's own innermost frame
        type: "RuntimeError",
        place: "summarize (diario/ai/summarize.py)",
        message: "could not summarize ~/Notes/taxes.md for <email> via <url>",
        level: "error",
        handled: 0,
        stack: JSON.stringify([
          { fn: "exec", file: "PySide6/QtCore.py", line: 12 },
          { fn: "on_click", file: "diario/ui/bubble.py", line: 41, app: true },
          { fn: "summarize", file: "diario/ai/summarize.py", line: 17, app: true },
        ]),
        platform: "python",
        sdk: "sentry.python/2.19.0",
        release: "diario@0.3.1",
        environment: "production",
        first_seen: NOW.toISOString(),
        last_seen: NOW.toISOString(),
      },
    ]);
    expect(w.counters()).toEqual({ "error_issue|RuntimeError\tsummarize (diario/ai/summarize.py)": 1, "error_type|RuntimeError": 1, "errors|": 1 });
    // the app's dashboard is live from its first error
    expect((await w.project()).last_event).toBe(NOW.toISOString());
  });

  it("never kept, whatever the SDK sent: local variables, source lines, absolute paths, the user, the request, breadcrumbs, tags, extra, contexts, modules, the machine's name; and nothing reaches R2", async () => {
    const w = await world();
    expect((await w.gz(oneError())).status).toBe(200);
    const all = w.everything();
    expect(all).toContain("RuntimeError");
    for (const gone of ["SECRET", "marco", "Marcos-MacBook", "203.0.113.7", "user-17", "mail.example.com", "api.example.com", "CPython", "pyside6", "/Users/", "site-packages", "KeyError"]) {
      expect(all, gone).not.toContain(gone);
    }
    expect(w.puts).toEqual([]);
  });

  it("the body is read as the SDK compressed it: gzip, Brotli (sentry-python's choice when that package is installed), deflate or not at all", async () => {
    const body = oneError();
    const brotli = (() => {
      try {
        new DecompressionStream("brotli" as "gzip");
        return true;
      } catch {
        return false;
      }
    })();
    for (const [encoding, bytes] of [
      ["gzip", gzipSync(body)],
      ["deflate", deflateSync(body)],
      ...(brotli ? [["br", brotliCompressSync(body)] as const] : []),
      [null, body],
    ] as const) {
      const w = await world();
      const res = await w.send(bytes, sdkHeaders(w.p.token, encoding ? { "content-encoding": encoding } : {}));
      expect(res.status, String(encoding)).toBe(200);
      expect(w.errors().map((r) => r.type), String(encoding)).toEqual(["RuntimeError"]);
    }
    // an encoding this runtime cannot read is said so, never stored as noise
    const w = await world();
    const zstd = await w.send(body, sdkHeaders(w.p.token, { "content-encoding": "zstd" }));
    expect(zstd.status).toBe(415);
    expect(((await zstd.json()) as { error: string }).error).toContain("gzip, deflate or br");
    const garbage = await w.send(enc.encode("not gzip at all"), sdkHeaders(w.p.token, { "content-encoding": "gzip" }));
    expect(garbage.status).toBe(400);
    expect(w.errors()).toEqual([]);
  });

  it("limits: a body over the cap, or one that unpacks past the decoded cap, is refused with 413 and nothing is kept", async () => {
    const w = await world();
    expect((await w.send(new Uint8Array(SENTRY_MAX_BODY + 1))).status).toBe(413);
    // a few kilobytes that unpack into more than the decoded cap
    const bomb = gzipSync(new Uint8Array(SENTRY_MAX_DECODED + 1024));
    expect(bomb.byteLength).toBeLessThan(SENTRY_MAX_BODY);
    expect((await w.send(bomb, sdkHeaders(w.p.token, { "content-encoding": "gzip" }))).status).toBe(413);
    expect(await inflate(bomb, "gzip", SENTRY_MAX_DECODED)).toBe("too large");
    expect((await w.send("this is not an envelope")).status).toBe(400);
    expect(w.errors()).toEqual([]);
    expect(w.counters()).toEqual({});
  });

  it("the key: the DSN's key must be an app's project key (X-Sentry-Auth, ?sentry_key= or the envelope's own dsn); any other is refused and nothing is kept", async () => {
    const w = await world();
    const plain = { "content-type": "text/plain;charset=UTF-8" };
    // a browser SDK names the key in the query string, with a content type that needs no preflight
    expect((await w.send(oneError(), plain, { path: `/api/1/envelope/?sentry_key=${w.p.token}&sentry_version=7&sentry_client=sentry.javascript.browser%2F9.0.0` })).status).toBe(200);
    // the envelope's own header may carry the whole DSN
    const second = pythonEvent({ event_id: "a".repeat(32) });
    expect((await w.send(oneError(second, { event_id: "a".repeat(32), dsn: `https://${w.p.token}@genclass.dev/1` }), plain)).status).toBe(200);
    expect(w.counters()["errors|"]).toBe(2);
    // any number where Sentry's project id goes: SDKs want one, the collector does not read it
    expect((await w.send(oneError(pythonEvent({ event_id: "b".repeat(32) }), { event_id: "b".repeat(32) }), sdkHeaders(w.p.token), { path: "/api/4509812345/envelope/" })).status).toBe(200);
    expect(w.counters()["errors|"]).toBe(3);

    for (const key of ["gc_NotAProject0123456789a", "0123456789abcdef0123456789abcdef", ""]) {
      const res = await w.send(oneError(pythonEvent({ event_id: "c".repeat(32) }), { event_id: "c".repeat(32) }), key ? sdkHeaders(key) : plain);
      expect(res.status, key).toBe(403);
      expect(((await res.json()) as { error: string }).error).toContain("project key");
    }
    expect(w.counters()["errors|"]).toBe(3);
    // without the dashboards' database there is no app to count for
    const bare = await handle(new Request("https://genclass.dev/api/1/envelope/", { method: "POST", body: oneError(), headers: sdkHeaders(w.p.token) }), { BUCKET: w.env.BUCKET }, { now: () => NOW });
    expect(bare.status).toBe(503);
  });

  it("only errors are read: transactions, sessions, attachments (binary, with line breaks and a forged item inside), client reports and events of another type are skipped", async () => {
    const w = await world();
    // an attachment whose bytes hold a line break and what looks like an event item: `length` keeps it one payload
    const forged = enc.encode(`\n{"type":"event"}\n${JSON.stringify(pythonEvent({ event_id: "d".repeat(32) }))}\n`);
    const quiet = envelope(sdkHeader, [
      [{ type: "transaction" }, { type: "transaction", transaction: "/SECRET/route", spans: [], contexts: { trace: {} } }],
      [{ type: "sessions" }, { aggregates: [{ started: "2026-11-29T11:00:00Z", exited: 3 }] }],
      [{ type: "attachment", filename: "screenshot.png", content_type: "image/png" }, forged],
      [{ type: "client_report" }, { timestamp: 1, discarded_events: [] }],
      // an `event` item that is a transaction by its own type
      [{ type: "event" }, { type: "transaction", message: "SECRET not an error" }],
    ]);
    const res = await w.gz(quiet);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: EVENT_ID });
    expect(w.errors()).toEqual([]);
    expect(w.counters()).toEqual({});
    // its sessions are kept for Releases (src/platform): the app has reported, though no error did
    expect((await w.project()).last_event).toBe("2026-11-29T12:00:00.000Z");
    expect(w.everything()).not.toContain("SECRET");
    // the same items around a real error: the error is the one thing read
    const mixed = envelope(sdkHeader, [
      [{ type: "attachment", filename: "a.bin" }, forged],
      [{ type: "event", content_type: "application/json" }, pythonEvent()],
      [{ type: "transaction" }, { type: "transaction", transaction: "/x" }],
    ]);
    expect((await w.gz(mixed)).status).toBe(200);
    expect(w.counters()["errors|"]).toBe(1);
    expect(parseEnvelope(mixed)!.payloads).toHaveLength(1);
  });

  it("an envelope sent twice is counted once; the same kind of error again is counted again and its row holds the latest one", async () => {
    const w = await world();
    expect((await w.gz(oneError())).status).toBe(200);
    expect((await w.gz(oneError())).status).toBe(200);
    expect(w.counters()["errors|"]).toBe(1);
    const later = new Date(NOW.getTime() + 3_600_000);
    const again = pythonEvent({ event_id: "e".repeat(32), release: "diario@0.3.2" });
    (again.exception as { values: { value: string }[] }).values[1]!.value = "could not summarize: the model answered nothing";
    expect((await w.send(oneError(again, { ...sdkHeader, event_id: "e".repeat(32) }), sdkHeaders(w.p.token), { now: later })).status).toBe(200);
    expect(w.counters()["errors|"]).toBe(2);
    expect(w.errors()).toHaveLength(1);
    expect(w.errors()[0]).toMatchObject({ message: "could not summarize: the model answered nothing", release: "diario@0.3.2", first_seen: NOW.toISOString(), last_seen: later.toISOString() });
  });

  it("a message with no exception (logging's logger.error, capture_message) is kept as a Message, told apart by its text before values were filled in", async () => {
    const w = await world();
    const logged = (id: string, n: number) => ({
      event_id: id.repeat(32),
      level: "error",
      logger: "diario.sync",
      platform: "python",
      logentry: { message: "sync failed for note %s after %d tries", params: [`note-${n}`, n], formatted: `sync failed for note note-${n} after ${n} tries` },
      sdk: { name: "sentry.python", version: "2.19.0" },
    });
    expect((await w.gz(oneError(logged("1", 3), { event_id: "1".repeat(32) }))).status).toBe(200);
    expect((await w.gz(oneError(logged("2", 5), { event_id: "2".repeat(32) }))).status).toBe(200);
    // capture_message("...") with its default level, and the older shape with `message` as a string
    expect((await w.gz(oneError({ event_id: "3".repeat(32), level: "info", message: "started in 1200 ms" }, { event_id: "3".repeat(32) }))).status).toBe(200);
    expect(w.errors().map((r) => [r.type, r.place, r.message, r.level])).toEqual([
      ["Message", "started in 0 ms", "started in 1200 ms", "info"],
      ["Message", "sync failed for note %s after %d tries", "sync failed for note note-5 after 5 tries", "error"],
    ]);
    expect(w.counters()).toMatchObject({ "errors|": 3, "error_type|Message": 3, "error_issue|Message\tsync failed for note %s after %d tries": 2 });
    // an event that carries neither an exception nor a message is not an error
    expect(errorEvent({ event_id: "4".repeat(32), level: "error", extra: { a: 1 } }, 0)).toBeNull();
  });

  it("a logged line with a different long token each time is one kind of error, and nothing of a token is in its place, its message or the counters", async () => {
    const w = await world();
    for (const [i, sub] of ["user-1", "user-2", "user-3"].entries()) {
      const token = `${b64({ alg: "RS256", typ: "JWT", kid: "k".repeat(40) })}.${b64({ sub, email: `${sub}@example.com`, groups: ["a".repeat(60), "b".repeat(60)], exp: 1900000000 + i })}.${String(i).repeat(86)}`;
      const id = String(i + 1).repeat(32);
      expect((await w.gz(oneError({ event_id: id, level: "error", logentry: { message: `refresh failed id_token=${token}` } }, { event_id: id }))).status).toBe(200);
    }
    expect(w.errors().map((r) => [r.type, r.place, r.message])).toEqual([["Message", "refresh failed id_token=[redacted]", "refresh failed id_token=[redacted]"]]);
    expect(w.counters()["error_issue|Message\trefresh failed id_token=[redacted]"]).toBe(3);
    expect(w.everything()).not.toMatch(/eyJ|kkkk|ssss|0000000000/);
  });

  it("the place: the app's own innermost frame; the last frame when the SDK marked none; (unknown) without frames; a flat exception list is read too", async () => {
    const frame = (fn: string, file: string, app?: boolean) => ({ function: fn, filename: file, lineno: 7, ...(app === undefined ? {} : { in_app: app }) });
    const ev = (frames: unknown[] | null, exception?: unknown) => errorEvent({ exception: exception ?? { values: [{ type: "TypeError", value: "x is not a function", ...(frames ? { stacktrace: { frames } } : {}) }] } }, 0)!;
    // raised inside a library the app called: the place is the app's frame, the stack still ends in the library's
    expect(ev([frame("main", "app.py", true), frame("load", "app/io.py", true), frame("loads", "json/__init__.py", false)]).place).toBe("load (app/io.py)");
    expect(ev([frame("a", "one.js"), frame("b", "two.js")]).place).toBe("b (two.js)");
    expect(ev(null).place).toBe("(unknown)");
    expect(ev(null, [{ type: "ValueError", value: "flat" }])).toMatchObject({ t: "error", type: "ValueError", message: "flat", level: "error", handled: null });
    // a file as a URL keeps its path only; an absolute path loses the home directory's name and keeps its last parts
    const js = ev([{ function: "onClick", filename: "http://localhost:3000/static/js/main.4f2a.js?token=SECRET", lineno: 1, colno: 99 }, { function: "render", filename: "C:\\Users\\Marco\\AppData\\Local\\Diario\\app\\ui\\view.py", lineno: 3 }]);
    expect(js.stack).toEqual([{ fn: "onClick", file: "static/js/main.4f2a.js", line: 1 }, { fn: "render", file: "Diario/app/ui/view.py", line: 3 }]);
    expect(JSON.stringify(js)).not.toMatch(/SECRET|Marco|localhost/);
  });

  it("an app in an error loop is told to back off: 429 with Retry-After, per client address first, then per app and address (a hash, never the address)", async () => {
    const keys: string[] = [];
    const limiter = (name: string, success: () => boolean) => ({ async limit({ key }: { key: string }) { keys.push(`${name}:${key}`); return { success: success() }; } });
    let appBudget = true;
    const w = await world({ LIMIT: limiter("ip", () => true), SESSION_LIMIT: limiter("app", () => appBudget) });
    expect((await w.send(oneError(), sdkHeaders(w.p.token), { ip: "198.51.100.7" })).status).toBe(200);
    appBudget = false;
    const res = await w.send(oneError(pythonEvent({ event_id: "f".repeat(32) }), { event_id: "f".repeat(32) }), sdkHeaders(w.p.token), { ip: "198.51.100.7" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(w.counters()["errors|"]).toBe(1);
    expect(keys[0]).toBe("ip:198.51.100.7");
    expect(keys[1]).toMatch(/^app:err:[0-9a-f]{32}$/);
    expect(keys[1]).not.toContain("198.51.100.7");
    expect(keys[1]).not.toContain(w.p.token);
    // the per-address ceiling is asked before the body is read
    const shut = await world({ LIMIT: limiter("ip", () => false) });
    const refused = await shut.send(oneError(), sdkHeaders(shut.p.token), { ip: "198.51.100.8" });
    expect([refused.status, refused.headers.get("retry-after")]).toEqual([429, "60"]);
    expect(shut.errors()).toEqual([]);
  });

  it("an older SDK's /api/<number>/store/ (one event as JSON) is read the same; a browser's preflight is answered; other methods are not allowed", async () => {
    const w = await world();
    const res = await w.send(gzipSync(enc.encode(JSON.stringify(pythonEvent()))), sdkHeaders(w.p.token, { "content-type": "application/json", "content-encoding": "gzip" }), { path: "/api/1/store/" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: EVENT_ID });
    expect(w.errors().map((r) => r.type)).toEqual(["RuntimeError"]);
    expect((await w.send("[1, 2]", sdkHeaders(w.p.token), { path: "/api/1/store/" })).status).toBe(400);
    const pre = await handle(new Request("https://genclass.dev/api/1/envelope/", { method: "OPTIONS" }), w.env, { now: () => NOW });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("*");
    expect(pre.headers.get("access-control-allow-headers")).toContain("x-sentry-auth");
    expect((await handle(new Request("https://genclass.dev/api/1/envelope/"), w.env, { now: () => NOW })).status).toBe(405);
    // an envelope with no event at all is still answered with an id (one of the collector's own)
    const empty = await w.send(JSON.stringify({ sent_at: "2026-11-29T12:00:00Z" }) + "\n");
    expect(empty.status).toBe(200);
    expect(((await empty.json()) as { id: string }).id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("an `error` event in a batch posted to /v1/events is not read: errors come only through the SDK's route, and that route does what it did before", async () => {
    const w = await world();
    const event = { t: "error", seq: 0, type: "Boom", place: "anywhere", message: "written by hand", vars: { leak: "SECRETVAR" } };
    const body = JSON.stringify({ schema: "genclass-telemetry/1", sid: "handmade-sid-0001", sent: 1, runtime: "x", model: null, token: w.p.token, events: [event] });
    expect((await w.send(body, { "content-type": "text/plain" }, { path: "/v1/events" })).status).toBe(202);
    expect(w.errors()).toEqual([]);
    expect(w.counters()).toEqual({});
    // the batch itself goes where every batch goes (R2, as sent), and nothing of it into the dashboard's tables
    expect(w.puts).toHaveLength(1);
    expect(w.everything()).not.toContain("SECRETVAR");
  });

  it("every field is cut to its limit, an unknown level is an error, and cutting twice changes nothing", () => {
    const ev = errorEvent(
      {
        level: "catastrophic",
        platform: "p".repeat(100),
        release: "r".repeat(100),
        exception: {
          values: [
            {
              type: `Boom\tTab\n${"T".repeat(200)}`,
              value: `mail eve@example.com at https://evil.example/x ${"m ".repeat(500)}`,
              mechanism: { handled: "no" },
              stacktrace: { frames: Array.from({ length: 80 }, (_, i) => ({ function: `f${i}`, filename: "/home/eve/project/src/deep/dir/mod.py", lineno: i + 1, vars: { leak: "SECRET" }, in_app: i % 2 === 0 })) },
            },
          ],
        },
      },
      0,
    )!;
    expect(String(ev.type)).toHaveLength(ERROR_TYPE_MAX);
    expect(String(ev.type).startsWith("Boom Tab T")).toBe(true);
    expect(String(ev.message).length).toBeLessThanOrEqual(ERROR_MESSAGE_MAX);
    expect(String(ev.message).startsWith("mail <email> at <url> m m m")).toBe(true);
    expect([ev.level, ev.handled, String(ev.platform).length, String(ev.release).length]).toEqual(["error", null, 24, 64]);
    const stack = ev.stack as Frame[];
    expect(stack).toHaveLength(30);
    expect(stack[29]).toEqual({ fn: "f79", file: "src/deep/dir/mod.py", line: 80 });
    expect(stack[28]).toEqual({ fn: "f78", file: "src/deep/dir/mod.py", line: 79, app: true });
    expect(ev.place).toBe("f78 (src/deep/dir/mod.py)");
    expect(String(ev.place).length).toBeLessThanOrEqual(ERROR_PLACE_MAX);
    expect(JSON.stringify(ev)).not.toMatch(/SECRET|eve@|\/eve\/|evil/);
    // the dashboard applies errorRow again to what the route made
    expect({ t: "error", seq: 0, ...errorRow(ev)! }).toEqual(ev);
  });

  it("scrub: addresses, query strings, what a secret-named setting is set to, e-mail addresses and the name in a home directory's path are taken out of a message; the rest is left", () => {
    const cases: [string, string][] = [
      ["GET https://api.example.com/v1/notes?user=7 failed", "GET <url> failed"],
      ["callback_https://hooks.example.com/t/SECRETTOKEN refused", "callback_<url> refused"],
      ["GET api.example.com/v1/users/42?token=SECRETTOKEN failed", "GET <url> failed"],
      // requests and urllib3 quote the path and its query, with no scheme in front
      ["HTTPSConnectionPool(host='api.example.com', port=443): Max retries exceeded with url: /v1/chat?key=SECRETKEY&user=marco", "HTTPSConnectionPool(host='api.example.com', port=443): Max retries exceeded with url: /v1/chat?<query>"],
      ["login failed: /login?email=marco%40example.com", "login failed: /login?<query>"],
      ["no such user: ana.maria+test@mail.example.org (id 7)", "no such user: <email> (id 7)"],
      ["reset sent to marco%40example.com twice", "reset sent to <email> twice"],
      ["bad header Authorization: Bearer abc.def.ghi", "bad header Authorization: [redacted]"],
      ["connect failed (api_key='abc123', retries=3)", "connect failed (api_key='[redacted]', retries=3)"],
      ["[Errno 2] No such file or directory: '/Users/marco/Library/Application Support/Diario/db.sqlite'", "[Errno 2] No such file or directory: '~/Library/Application Support/Diario/db.sqlite'"],
      // Python's own text for a Windows path: repr() doubles every backslash
      ["[Errno 2] No such file or directory: 'C:\\\\Users\\\\Marco\\\\notes.db'", "[Errno 2] No such file or directory: '~\\\\notes.db'"],
      // lower case, and a name with a space in it
      ["cannot open c:\\users\\marco rossi\\notes.db and /home/ana/.config/diario.toml", "cannot open ~\\notes.db and ~/.config/diario.toml"],
      // a home directory that is not at the root: WSL, and the systems that keep it under /var or /export
      ["open /mnt/c/Users/Marco/proj/a.txt failed; also /var/home/marco/x and /export/home/ana/y", "open ~/proj/a.txt failed; also ~/x and ~/y"],
      // forward slashes after a drive (Qt, CMake), a name with a space in it
      ["cannot open 'C:/Users/Marco Rossi/AppData/Local/Diario/db.sqlite'", "cannot open '~/AppData/Local/Diario/db.sqlite'"],
      // a secret's name written together, with parts around the word, or quoted as JSON and Python write it
      ["refresh failed: accessToken=abc123 clientSecret=def456 dbPassword=ghi789", "refresh failed: accessToken=[redacted] clientSecret=[redacted] dbPassword=[redacted]"],
      ["boto: AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI private_key=MIIEvQ secret_key=s3 signing_key=k9", "boto: AWS_SECRET_ACCESS_KEY=[redacted] private_key=[redacted] secret_key=[redacted] signing_key=[redacted]"],
      ["cwd is 'C:\\Users\\Marco Rossi'", "cwd is '~'"],
      ['bad body {"user": "x", "password": "hunter2"}', 'bad body {"user": "x", "password": "[redacted]"}'],
      ["bad body {'api_key': 'k-123'}", "bad body {'api_key': '[redacted]'}"],
      ["rejected Cookie: sessionid=abc123def", "rejected Cookie: [redacted]"],
      // a signed token with no name in front of it, and one far longer than any other value
      [`got 401 with Bearer ${JWT}`, "got 401 with Bearer [redacted]"],
      [`refresh failed id_token=${LONG_JWT}`, "refresh failed id_token=[redacted]"],
      // an identity provider's token with many claims, with no name in front of it: whole, not up to a length
      [`Invalid access token ${HUGE_JWT}`, "Invalid access token [redacted]"],
      // a name after a long run of name characters (a request id in front of it)
      ["failed request-id-1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed-1b9d6bcd-token=SECRETVALUE", "failed request-id-1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed-1b9d6bcd-token=[redacted]"],
      // slashes escaped as JSON may write them (PHP), mixed after a drive, a network share, a home on another drive
      ['bad row {"file":"\\/home\\/marco\\/public_html\\/app.php"}', 'bad row {"file":"~\\/public_html\\/app.php"}'],
      ["open C:\\Users/marco/x and C:/Users\\marco\\y failed", "open ~/x and ~\\y failed"],
      ["open \\\\corp-fs\\Users\\marco\\x failed; D:\\home\\ana\\y too", "open ~\\x failed; ~\\y too"],
      // an address whose host starts with numbers is still an e-mail address
      ["mail to marco@1.2.example.com and ana@8.8.dev bounced", "mail to <email> and <email> bounced"],
    ];
    expect(HUGE_JWT.split(".")[1]!.length).toBeGreaterThan(1000);
    expect(LONG_JWT.length).toBeGreaterThan(380);
    for (const [sent, kept] of cases) expect(scrub(sent), sent).toBe(kept);
    // left as they are: a version, a time, a relative path with a folder called users, a parser's word
    for (const same of ["division by zero in package foo@1.2.3 at 10:42", "cannot import docs/users/guide.md", "Unexpected token o in JSON at position 1", "'NoneType' object has no attribute 'title'"]) {
      expect(scrub(same), same).toBe(same);
    }
    // nor these: a route or a folder called users is not a home directory, a file's name with a folder after it is
    // not a host, and a package with its version is not an e-mail address
    for (const same of [
      "Cannot GET /users/123",
      'No route matches [GET] "/users/sign_in"',
      "Cannot find module '/app/dist/users/users.service'",
      "Cannot find module 'chart.js/auto'",
      "Module not found: react@18.2.0-rc.next/jsx-runtime",
      "include path -Isrc/home/widgets missing",
    ]) {
      expect(scrub(same), same).toBe(same);
    }
    // a name (a type, a function, a release) loses addresses and home directories only: a version stays a version
    expect(scrubName("diario@2.1.0.dev1")).toBe("diario@2.1.0.dev1");
    expect(scrubName("{closure:/home/marco/site/app/Http/routes.php:12}")).toBe("{closure:~/site/app/Http/routes.php:12}");
  });

  it("a frame's file: a relative path as sent; an absolute one without the home directory, the volume or the drive; of a script's address the path only, of a page's address nothing", () => {
    const frame = (filename: string) => (errorEvent({ exception: { values: [{ type: "E", value: "x", stacktrace: { frames: [{ function: "load", filename, lineno: 9 }] } }] } }, 0)!.stack as Frame[])[0]!;
    const cases: [string, string][] = [
      // what an SDK normally sends, a folder called users included
      ["diario/ui/bubble.py", "diario/ui/bubble.py"],
      ["users/models.py", "users/models.py"],
      // sentry-python sends the absolute path when a frame has no module
      ["/Users/marco/dev/diario/main.py", "~/dev/diario/main.py"],
      ["/Volumes/MarcoSSD/proj/main.py", "proj/main.py"],
      ["D:\\Marco\\app\\main.py", "app/main.py"],
      ["c:\\users\\marco\\app\\main.py", "~/app/main.py"],
      ["C:\\Users\\Marco\\AppData\\Local\\Diario\\app\\ui\\view.py", "Diario/app/ui/view.py"],
      ["file:///C:/Users/Marco/proj/index.mjs", "~/proj/index.mjs"],
      ["/mnt/c/Users/Marco/proj/app.py", "~/proj/app.py"],
      ["/var/home/marco/proj/app.py", "~/proj/app.py"],
      // a path on the system's own disk is the app's own layout: kept, a folder called users or home included
      ["/srv/app/users/models.py", "srv/app/users/models.py"],
      ["/app/routes/index.js", "app/routes/index.js"],
      ["/app/models/index.js", "app/models/index.js"],
      ["/app/dist/users/guards/index.js", "dist/users/guards/index.js"],
      ["/srv/app/home/controllers/feed.js", "app/home/controllers/feed.js"],
      ["/app/Jobs/Send.php", "app/Jobs/Send.php"],
      // a mount with the user's name in it, and a volume with a home directory on it
      ["/media/marco/USB/proj/a.py", "proj/a.py"],
      ["/Volumes/Backup/Users/marco/proj/a.py", "~/proj/a.py"],
      ["C:/Users/Marco Rossi/AppData/Local/Diario/main.py", "AppData/Local/Diario/main.py"],
      // a folder's name may hold a # (a query is cut from a path, a fragment is not)
      ["C#/src/Program.cs", "C#/src/Program.cs"],
      ["src/app.js?v=SECRETTOKEN", "src/app.js"],
      // a bundler's path is the project's own, unless it names a drive
      ["webpack:///./src/app.js", "src/app.js"],
      ["webpack:///C:/Users/Marco/app.js", "~/app.js"],
      ["http://localhost:5173/@fs/Users/marco/proj/src/x.ts", "~/proj/src/x.ts"],
      ["app:///main.js", "main.js"],
      // a path that starts like a drive again once it is cut settles before it is kept
      ["/a/b/c:/d/e:/g.js", "g.js"],
      ["/opt/venv/lib/python3.12/site-packages/PySide6/QtCore.py", "python3.12/site-packages/PySide6/QtCore.py"],
      // a script: never the host or the query; a folder that names one thing is :id
      ["http://localhost:3000/static/js/main.4f2a.js?token=SECRET", "static/js/main.4f2a.js"],
      ["https://app.example.com/users/42/assets/app.3f9c2b1a.js", "users/:id/assets/app.3f9c2b1a.js"],
      ["https://app.example.com/100%/main.js?token=SECRETTOKEN", "100%/main.js"],
      // an inline script's "file" is the page's address, which can hold a reset link's token
      ["https://app.example.com/reset-password/SECRETTOKEN/confirm", "(page)"],
      ["https://app.example.com/", "(page)"],
      ["blob:https://app.example.com/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed", "(page)"],
      // any scheme's page address, not only http: an app in a web view, an extension
      ["capacitor://localhost/users/marco@example.com/reset/SECRETVALUE0123456789abcdef", "(page)"],
      ["tauri://localhost/settings/SECRETVALUE0123456789abcdef", "(page)"],
      ["custom://h/a/marco@example.com/b.js", "a/:id/b.js"],
      ["chrome-extension://abcdefghijklmnopabcdefghijklmnop/content.js", "content.js"],
      // an address taken apart by hand: a user and a port in the host, a host that is not ASCII, no scheme at all
      ["https://user:SECRET@app.example.com:8443/static/app.js?x=1#y", "static/app.js"],
      ["http://例え.テスト/static/main.js", "static/main.js"],
      ["//intranet.example.com/lib/app.js", "lib/app.js"],
      // a path that merely starts with two slashes (a root joined to an absolute path) is still a path
      ["//home/marco/app/x.py", "~/app/x.py"],
      ["//Users/marco/x.py", "~/x.py"],
      // a drive where a file: address's host would stand, in the forms it is written
      ["file://D:/marco/app/x.py", "app/x.py"],
      ["file://c:\\users\\marco\\x.py", "~/x.py"],
      ["file:///C|/Users/marco/x.py", "~/x.py"],
      ["file://buildhost/srv/app/x.py", "srv/app/x.py"],
      // slashes a browser passes over before the host
      ["https:///intranet.example.com/app.js", "app.js"],
      ["https://\\intranet.example.com/static/app.js", "static/app.js"],
      // a bundler's path is the project's own: no file ending needed, a folder's name kept as it is
      ["webpack:///./src/store/index", "src/store/index"],
      ["webpack:///webpack/bootstrap", "webpack/bootstrap"],
      ["webpack:///./src/components/Checkout2024/Form.tsx", "src/components/Checkout2024/Form.tsx"],
      ["webpack://app/./src/pages/home/index.tsx", "src/pages/home/index.tsx"],
      ["webpack-internal:///./node_modules/@sentry/browser/esm/index.js", "node_modules/@sentry/browser/esm/index.js"],
      ["webpack:///home/marco/proj/src/a.js", "~/proj/src/a.js"],
      ["webpack:///C:/Users/Marco/src/app.js", "~/src/app.js"],
      // a fragment after a file's ending is cut from a path too
      ["a/b.js#SECRETVALUE", "a/b.js"],
      // a network share is read as a drive is; a home on another drive
      ["\\\\corp-fs\\Users\\marco\\app\\main.py", "~/app/main.py"],
      ["\\\\corp-fs\\builds\\out\\app\\main.py", "out/app/main.py"],
      ["D:\\home\\marco\\app\\main.py", "~/app/main.py"],
      // a volume's or a mount's name is dropped, the folder under it is kept (a drive's is not)
      ["/Volumes/Ext/proj/app/x.py", "proj/app/x.py"],
      ["/mnt/d/proj/app/x.py", "proj/app/x.py"],
    ];
    // the place and the stack name a file the same way, whatever it starts with
    for (const filename of ["/blob:blob:a.js", "webpack:///blob:src/a.js", "blob:blob:https://app.example.com/static/a.js", "webpack:///C:/Users/Marco/app.js", "webpack:///./src/store/index", "file:///C|/Users/marco/x.py", "//home/marco/app/x.py"]) {
      const ev = errorEvent({ exception: { values: [{ type: "E", value: "x", stacktrace: { frames: [{ function: "f", filename, in_app: true }] } }] } }, 0)!;
      expect(ev.place, filename).toBe(`f (${(ev.stack as Frame[])[0]!.file})`);
      expect({ t: "error", seq: 0, ...errorRow(ev)! }, filename).toEqual(ev);
    }
    // two files with the same name are two places (and so two kinds of error)
    expect(frame("/app/routes/index.js").file).not.toBe(frame("/app/models/index.js").file);
    // the place and the stack name the file the same way
    const bundled = errorEvent({ exception: { values: [{ type: "E", value: "x", stacktrace: { frames: [{ function: "f", filename: "webpack:///C:/Users/Marco/app.js", in_app: true }] } }] } }, 0)!;
    expect([bundled.place, (bundled.stack as Frame[])[0]!.file]).toEqual(["f (~/app.js)", "~/app.js"]);
    // a path cut at its limit never ends in a slash, so it reads the same the second time
    const long = frame(`${"d".repeat(59)}/${"e".repeat(59)}/${"f".repeat(30)}.py`).file!;
    expect(long).toBe(`${"d".repeat(59)}/${"e".repeat(59)}`);
    // nor in a slash and the dot that starts a hidden folder's name
    expect(frame(`${"d".repeat(118)}/.hidden/x.py`).file).toBe("d".repeat(118));
    for (const [sent, kept] of cases) {
      expect(frame(sent).file, sent).toBe(kept);
      // and once more, as the dashboard applies it
      expect(frame(kept).file, kept).toBe(kept);
    }
    // a function's name can hold a path (PHP's closures), a type and a release an address
    const odd = errorEvent(
      {
        release: "https://ci.example.com/job/42?token=SECRET",
        environment: "/Users/marco/dev",
        exception: { values: [{ type: "Boom https://a.example/b?t=SECRET", value: "x", stacktrace: { frames: [{ function: "{closure:/home/marco/site/app/Http/routes.php:12}", filename: "routes.php" }] } }] },
      },
      0,
    )!;
    expect([odd.type, odd.release, odd.environment, (odd.stack as Frame[])[0]!.fn]).toEqual(["Boom <url>", "<url>", "~/dev", "{closure:~/site/app/Http/routes.php:12}"]);
    expect(JSON.stringify(odd)).not.toMatch(/SECRET|marco/);
  });

  it("the work per event is bounded whatever the SDK sent: megabytes with nothing to split on are cut before any pattern runs (an SDK does not cut an exception's text)", () => {
    const started = performance.now();
    for (const value of ["a".repeat(2_000_000), "a.".repeat(1_000_000), "a@".repeat(1_000_000), "/home/".repeat(300_000), "\\Users\\".repeat(250_000), "?a=".repeat(600_000), "x ".repeat(1_000_000)]) {
      const ev = errorEvent({ release: value, logentry: { message: value }, exception: { values: [{ type: value, value, stacktrace: { frames: [{ function: value, filename: value }] } }] } }, 0)!;
      expect(String(ev.message ?? "").length).toBeLessThanOrEqual(ERROR_MESSAGE_MAX);
      expect(JSON.stringify(ev).length).toBeLessThan(2000);
    }
    // a pattern that goes back and forth over its input needs minutes for these; the limit is loose for a slow machine
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it("a whole envelope of the worst strings found is quick: runs of slashes and backslashes, and the slowest of a search over repeated pieces, in every field of 10 events with 30 frames each", () => {
    // found by timing every pair and 6,000 random repeats of the pieces the patterns read, then climbing from the worst,
    // and by a review: an address whose host is 2,000 characters that are not ASCII (the URL parser took 7 ms for
    // one, so 2 s for an envelope; the address is taken apart by hand now)
    expect(IDN_FILE).toHaveLength(2000);
    const units = ["\\", "/", "\\\\", "//", "/Users/tokenaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaacomaaaaaaaaaaaaaaavaraaaaaaa", "varpassword", "UserseyJ", "Use.usersa-", "Users1.a-", "@" + "a".repeat(65), "a-", "eyJa-", "token-", "/home/" + "a".repeat(64), "a.", "?a", "C:\\Users\\", "a@a.", IDN_FILE, "é /home/x x@b." + "c".repeat(24) + "d".repeat(17) + " token=v "];
    let slowest = 0;
    for (const unit of units) {
      const v = unit.repeat(Math.ceil(2000 / unit.length)).slice(0, 2000);
      const ev = { release: v, environment: v, platform: v, sdk: { name: v, version: v }, logentry: { message: v, formatted: v }, exception: { values: [{ type: v, value: v, stacktrace: { frames: Array.from({ length: 30 }, () => ({ function: v, filename: v, in_app: true })) } }] } };
      const one = () => {
        const started = performance.now();
        // the route makes the events, the dashboard applies errorRow to each again
        for (let i = 0; i < 10; i++) errorRow(errorEvent(ev, i)!);
        return performance.now() - started;
      };
      slowest = Math.max(slowest, one());
    }
    // about 80 ms for the slowest on a 2021 laptop (2 s there before the runs of slashes had a limit); the limit and
    // the test's own time are loose for CI's machine, which is several times slower
    expect(slowest).toBeLessThan(3000);
  }, 60_000);

  it("scrubbing twice changes nothing, for messages, names and whole events put together from awkward pieces", () => {
    const bits = ["https://a.example/x?y=1", "api.example.com/v1", "?token=abc&x=1", "marco@example.com", "marco%40example.com", "/Users/marco/x", "C:\\Users\\Marco Rossi\\x", "C:\\\\Users\\\\Marco\\\\n.db", "/mnt/c/Users/m/x", "/var/home/ana", "password='hunter2'", "Authorization: Bearer abc.def", "token=", "api_key: k1", "~", "<url>", "?<query>", "[redacted]", "<email>", "a.b.c/d", "foo@1.2.3", "x:y", "//", "\\", "'", " ", "(", ")", "=", ":", "home", "users", "file:///C:/Users/M/p.js", "data:text/plain,hi", "callback_https://h.example/t", "token=" + "t".repeat(300), "id_token=", JWT, LONG_JWT, "\\Users\\ ", "/home/bob\\x", "c:/d", "e:/g.js", "/a/b", "C:/Users/Marco Rossi/", '"password": "', "accessToken=", "Cookie: ", "chart.js/auto", "react@18.2.0", "/users/42", "/Volumes/Disk", "/mnt/c", "webpack:///", "blob:", "#", "?v=1", "capacitor://localhost/", "//host.example/", "\\\\server\\", "\\/home\\/x", "C:\\Users/", "D:\\home\\", ".js#x", "例え.テスト", "%0A", "%09", "%2F", "@fs/", "file://D:/", "file:///C|/", "https:///", "webpack:///./", "webpack://app/", "//home/", "/.", "C|/", "ng://", "x".repeat(117), "./", "x".repeat(70), "/".repeat(9), "\\".repeat(9)];
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const pick = () => bits[Math.floor(rnd() * bits.length)]!;
    for (let i = 0; i < 5000; i++) {
      const text = Array.from({ length: 1 + Math.floor(rnd() * 7) }, pick).join(rnd() < 0.5 ? " " : "");
      expect(scrub(scrub(text)), text).toBe(scrub(text));
      expect(scrubName(scrubName(text)), text).toBe(scrubName(text));
      const ev = errorEvent({ release: pick(), environment: pick(), exception: { values: [{ type: text, value: text, stacktrace: { frames: [{ function: text, filename: `${pick()}/${pick()}`, lineno: 3, in_app: true }, { function: pick(), filename: text }] } }] } }, 0);
      if (ev) expect({ t: "error", seq: 0, ...errorRow(ev)! }, text).toEqual(ev);
      const msg = errorEvent({ logentry: { message: text, formatted: text } }, 0);
      if (msg) expect({ t: "error", seq: 0, ...errorRow(msg)! }, text).toEqual(msg);
    }
  }, 60_000);

  it("an event over Sentry's own size limit is passed over unparsed, and items past the hundredth are not looked at", async () => {
    const w = await world();
    const big = pythonEvent({ event_id: "9".repeat(32), extra: { blob: "x".repeat(SENTRY_MAX_EVENT) } });
    const both = envelope(sdkHeader, [
      [{ type: "event" }, big],
      [{ type: "event" }, pythonEvent()],
    ]);
    expect(parseEnvelope(both)!.payloads).toHaveLength(1);
    expect((await w.gz(both)).status).toBe(200);
    expect(w.counters()["errors|"]).toBe(1);
    const report: [Record<string, unknown>, Record<string, unknown>] = [{ type: "client_report" }, { discarded_events: [] }];
    const many = envelope(sdkHeader, [...Array.from({ length: SENTRY_MAX_ITEMS }, () => report), [{ type: "event" }, pythonEvent({ event_id: "8".repeat(32) })]]);
    expect(parseEnvelope(many)!.payloads).toHaveLength(0);
    // the older endpoint's one event has the same limit
    expect((await w.send(JSON.stringify(big), sdkHeaders(w.p.token), { path: "/api/1/store/" })).status).toBe(413);
    expect(w.counters()["errors|"]).toBe(1);
  });

  it("a database that fails while the key is looked up answers 503 with Retry-After, never that the DSN is wrong", async () => {
    const w = await world();
    resetTokenCache();
    const db = {
      ...w.sql.api,
      prepare: (sql: string) => {
        if (sql.includes("FROM projects WHERE token")) throw new Error("D1 is down");
        return w.sql.api.prepare(sql);
      },
    };
    const res = await handle(new Request("https://genclass.dev/api/1/envelope/", { method: "POST", body: oneError(), headers: sdkHeaders(w.p.token) }), { ...w.env, DB: db }, { now: () => NOW });
    expect([res.status, res.headers.get("retry-after")]).toEqual([503, "60"]);
    expect(((await res.json()) as { error: string }).error).toBe("storage unavailable");
    // the same when the key is only in the envelope's own header
    resetTokenCache();
    const plain = await handle(new Request("https://genclass.dev/api/1/envelope/", { method: "POST", body: oneError(pythonEvent(), { ...sdkHeader, dsn: `https://${w.p.token}@genclass.dev/1` }) }), { ...w.env, DB: db }, { now: () => NOW });
    expect(plain.status).toBe(503);
    expect(w.errors()).toEqual([]);
  });

  it("the same for an app's extra key: a lookup that fails answers 503 and is not remembered as \"no such app\"", async () => {
    const w = await world();
    const extra = "gc_ExtraKeyOfTheSameApp01";
    w.sql.db.prepare("INSERT INTO app_keys (token, project_token, created) VALUES (?, ?, ?)").run(extra, w.p.token, NOW.toISOString());
    resetTokenCache();
    let down = true;
    const db = {
      ...w.sql.api,
      prepare: (sql: string) => {
        if (down && sql.includes("FROM app_keys")) throw new Error("D1 is down");
        return w.sql.api.prepare(sql);
      },
    };
    const post = () => handle(new Request("https://genclass.dev/api/1/envelope/", { method: "POST", body: oneError(), headers: sdkHeaders(extra) }), { ...w.env, DB: db }, { now: () => NOW });
    const res = await post();
    expect([res.status, res.headers.get("retry-after")]).toEqual([503, "60"]);
    // the database is back: the same isolate, the same second, and the error is kept for the extra key's app
    down = false;
    expect((await post()).status).toBe(200);
    expect(w.errors().map((r) => r.token)).toEqual([w.p.token]);
    // a database without the extra keys' table (before migration 0022) still reads as "no extra key"
    resetTokenCache();
    w.sql.db.exec("DROP TABLE app_keys");
    expect((await post()).status).toBe(403);
  });
});

describe("errors on the app's dashboard: stats, plans, retention, deletion (src/dashboard.ts)", () => {
  it("stats: the kinds of error seen in the period with their counts, the latest first; never part of detections", async () => {
    const w = await world();
    await w.gz(oneError());
    const other = { event_id: "a".repeat(32), platform: "python", exception: { values: [{ type: "ValueError", value: "bad date", mechanism: { type: "generic", handled: true }, stacktrace: { frames: [{ function: "parse_date", filename: "diario/dates.py", lineno: 9, in_app: true }] } }] } };
    for (const [i, id] of ["a", "b", "c"].entries()) {
      await w.send(oneError({ ...other, event_id: id.repeat(32) }, { event_id: id.repeat(32) }), sdkHeaders(w.p.token), { now: new Date(NOW.getTime() + (i + 1) * 60_000) });
    }
    const st = await stats(w.sql.api, await w.project(), "7d", new Date(NOW.getTime() + 600_000));
    expect(st.totals.errors).toBe(4);
    expect(st.totals.detections ?? 0).toBe(0);
    expect(st.totals.sessions ?? 0).toBe(0);
    expect(st.breakdowns.error_type).toEqual([{ key: "ValueError", count: 3 }, { key: "RuntimeError", count: 1 }]);
    expect(st.errors!.map((e) => [e.type, e.place, e.count, e.handled, e.first, e.last])).toEqual([
      ["ValueError", "parse_date (diario/dates.py)", 3, true, new Date(NOW.getTime() + 60_000).toISOString(), new Date(NOW.getTime() + 180_000).toISOString()],
      ["RuntimeError", "summarize (diario/ai/summarize.py)", 1, false, NOW.toISOString(), NOW.toISOString()],
    ]);
    expect(st.errors![1]!.stack).toHaveLength(3);
    expect(st.recent).toEqual([]);
    // a kind last seen before the period is not listed in it
    const later = await stats(w.sql.api, await w.project(), "24h", new Date(NOW.getTime() + 3 * 86_400_000));
    expect(later.errors).toEqual([]);
    expect(later.totals.errors ?? 0).toBe(0);
  });

  it("Free (no `problems` entitlement) keeps how many errors there were; which, where and their stacks are left out", async () => {
    const w = await world();
    await w.gz(oneError());
    const st = await stats(w.sql.api, await w.project(), "7d", NOW);
    const free = stripProblems(st, problemsLock("https://genclass.dev/account/billing"));
    expect(free.totals.errors).toBe(1);
    expect(free.errors).toEqual([]);
    expect(free.breakdowns.error_issue).toBeUndefined();
    expect(free.breakdowns.error_type).toBeUndefined();
    expect(JSON.stringify(free)).not.toContain("summarize");
  });

  it("an app keeps its latest ERROR_KINDS kinds of error; a kind not seen for 90 days is deleted by the daily sweep", async () => {
    const w = await world();
    for (let i = 0; i < ERROR_KINDS + 5; i++) {
      const id = i.toString(16).padStart(32, "0");
      const ev = { event_id: id, exception: { values: [{ type: `Error${i}`, value: "x" }] } };
      expect((await w.send(oneError(ev, { event_id: id }), sdkHeaders(w.p.token), { now: new Date(NOW.getTime() + i * 1000) })).status).toBe(200);
    }
    const kept = w.errors().map((r) => String(r.type));
    expect(kept).toHaveLength(ERROR_KINDS);
    expect(kept).not.toContain("Error0");
    expect(kept).toContain(`Error${ERROR_KINDS + 4}`);
    // every one is still counted
    expect(w.counters()["errors|"]).toBe(ERROR_KINDS + 5);

    // as production runs the sweep: with the plans that keep their counters longer (here every app, for a year)
    const longer = { tokens: "SELECT token FROM projects", params: [], days: 365 };
    const keyed = () => w.sql.rows("SELECT COUNT(*) AS n FROM daily WHERE metric IN ('error_type', 'error_issue')")[0]!.n as number;
    await retention(w.sql.api, new Date(NOW.getTime() + 89 * 86_400_000), longer);
    expect(w.errors()).toHaveLength(ERROR_KINDS);
    expect(keyed()).toBeGreaterThan(0);
    // 90 days on every plan: a longer history is for the counters, never for text an app wrote. Production's daily
    // run sweeps the platform's issues (the same errors, grouped: src/platform/issues.ts) with it.
    await retention(w.sql.api, new Date(NOW.getTime() + 91 * 86_400_000), longer);
    await platformRetention(w.sql.api, undefined, new Date(NOW.getTime() + 91 * 86_400_000));
    expect(w.errors()).toEqual([]);
    // the counters keyed by that text (the type, the type and place) go with it; how many errors there were stays
    expect(keyed()).toBe(0);
    expect(w.sql.rows("SELECT COUNT(*) AS n FROM daily WHERE metric = 'errors'")[0]!.n).toBe(1);
    expect(w.everything()).not.toMatch(/Error\d/);
    const st = await stats(w.sql.api, await w.project(), "1y", new Date(NOW.getTime() + 91 * 86_400_000));
    expect([st.totals.errors, st.breakdowns.error_issue, st.breakdowns.error_type, st.errors]).toEqual([ERROR_KINDS + 5, undefined, undefined, []]);
  });

  it("the daily sweep deletes the errors of an app that is gone (a key stays known for a few minutes after its app is deleted)", async () => {
    const w = await world();
    await w.gz(oneError());
    w.sql.db.prepare("INSERT INTO errors (token, type, place, message, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?)").run("gc_AnAppThatIsGone0123456", "RuntimeError", "(unknown)", "sent after its app was deleted", NOW.toISOString(), NOW.toISOString());
    expect(w.errors()).toHaveLength(2);
    // its counters, which hold the same text as keys
    const gone = "gc_AnAppThatIsGone0123456";
    for (const [table, col, at] of [["daily", "day", "2026-11-29"], ["hourly", "hour", "2026-11-29T12"]] as const) {
      for (const [metric, key] of [["errors", ""], ["error_type", "RuntimeError"], ["error_issue", "RuntimeError\tsent after its app was deleted"], ["sessions", ""]] as const) {
        w.sql.db.prepare(`INSERT INTO ${table} (token, ${col}, metric, key, count) VALUES (?, ?, ?, ?, 1)`).run(gone, at, metric, key);
      }
    }
    await retention(w.sql.api, new Date(NOW.getTime() + 3_600_000));
    expect(w.errors().map((r) => r.token)).toEqual([w.p.token]);
    expect(w.everything()).not.toContain("sent after its app was deleted");
    // only the errors' counters: the sweep leaves every other row of the table as it found it
    expect(w.sql.rows("SELECT metric FROM daily WHERE token = ? UNION ALL SELECT metric FROM hourly WHERE token = ?", gone, gone).map((r) => r.metric)).toEqual(["sessions", "sessions"]);
    // and the app that is still there keeps its own
    expect(w.counters()["errors|"]).toBe(1);
    expect(w.counters()["error_type|RuntimeError"]).toBe(1);
  });

  it("a database without migration 0026 (no `errors` table): batches, stats, the sweep and an envelope's answer all still work", async () => {
    const w = await world();
    w.sql.db.exec("DROP TABLE errors");
    // an ordinary batch is counted as before
    const batch = JSON.stringify({ schema: "genclass-telemetry/1", sid: "page-load-000001", sent: 1, runtime: "0.3.0", model: null, token: w.p.token, events: [{ t: "session", seq: 0, host: "shop.example", route: "/" }] });
    expect((await w.send(batch, { "content-type": "text/plain" }, { path: "/v1/events" })).status).toBe(202);
    const st = await stats(w.sql.api, await w.project(), "7d", NOW);
    expect(st.totals.sessions).toBe(1);
    expect(st.errors).toEqual([]);
    await expect(retention(w.sql.api, NOW)).resolves.toBeUndefined();
    // the SDK is told the error was not kept, so it is not silently lost as "sent"
    const res = await w.gz(oneError());
    expect([res.status, res.headers.get("retry-after")]).toEqual([503, "60"]);
  });

  it("deleting an app, or its account, deletes the errors it reported", async () => {
    const sql = d1();
    const env: Env = { BUCKET: { async put() {} }, DB: sql.api };
    const { cookie } = await signedIn(env);
    const a = await createApp(env, cookie, "Diario");
    const b = await createApp(env, cookie, "Other");
    for (const [app, id] of [[a, "1"], [b, "2"]] as const) {
      const r = new Request("https://genclass.dev/api/1/envelope/", { method: "POST", body: oneError(pythonEvent({ event_id: id.repeat(32) }), { event_id: id.repeat(32) }), headers: sdkHeaders(app.token) });
      expect((await handle(r, env, { now: () => NOW })).status).toBe(200);
    }
    const tokens = () => sql.rows("SELECT token FROM errors ORDER BY token").map((r) => r.token);
    expect(tokens()).toEqual([a.token, b.token].sort());
    expect((await call(env, "DELETE", `/api/account/projects/${a.id}`, { body: { confirm: "delete" }, cookie })).status).toBe(204);
    expect(tokens()).toEqual([b.token]);
    expect((await call(env, "DELETE", "/api/account", { body: { confirm: "delete" }, cookie })).status).toBe(204);
    expect(sql.rows("SELECT id FROM accounts")).toEqual([]);
    expect(tokens()).toEqual([]);
  });
});

describe("dashboard page: errors from an app with no web page", () => {
  /** The dashboard for `st` in happy-dom with its own script run (as test/pages.test.ts renders it). */
  async function render(st: Stats, opts: DashboardOptions = {}) {
    const html = dashboardPage("NONCE", { name: st.name, token: st.token, created: st.created, lastEvent: st.lastEvent }, opts);
    const inBody = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)![1]!;
    const script = /<script nonce="NONCE">([\s\S]*?)<\/script>/.exec(inBody)![1]!;
    const win = new Window({ url: "https://genclass.dev/dashboard/sample" });
    const doc = win.document;
    doc.body.innerHTML = inBody.replace(/<script nonce="NONCE">[\s\S]*?<\/script>/, "");
    const fetch = async (u: string) => (u === "/api/account/glance" ? { ok: false, status: 401, json: async () => ({ ok: false }) } : { ok: true, status: 200, json: async () => st });
    const run = new Function("window", "document", "location", "localStorage", "fetch", "setInterval", "navigator", "IntersectionObserver", script);
    run(win, doc, win.location, win.localStorage, fetch, () => 0, win.navigator, class { observe() {} });
    win.dispatchEvent(new win.Event("pageshow"));
    await new Promise((r) => setTimeout(r, 20));
    const text = (sel: string) => (doc.querySelector(sel)?.textContent ?? "").replace(/\s+/g, " ").trim();
    const hidden = (id: string) => doc.getElementById(id)!.classList.contains("hidden");
    return { doc, text, hidden, html, close: () => win.happyDOM.close() };
  }

  async function reported(): Promise<Stats> {
    const w = await world();
    await w.gz(oneError());
    return stats(w.sql.api, await w.project(), "7d", NOW);
  }

  it("each kind of error is a card: its type, how many, the message, the place and the stack with the frame that raised first", async () => {
    const st = await reported();
    const p = await render(st);
    expect(p.hidden("errors-s")).toBe(false);
    expect(p.text("#errorsn")).toBe("1 error in the last 7 days");
    expect(p.doc.querySelectorAll("#errors article")).toHaveLength(1);
    expect(p.text("#errors h3")).toBe("RuntimeErrorNot caught");
    expect(p.text("#errors .n")).toBe("1");
    expect(p.text("#errors article > p")).toBe("could not summarize ~/Notes/taxes.md for <email> via <url>");
    expect(p.text("#errors .where code")).toBe("summarize (diario/ai/summarize.py)");
    expect(p.text("#errors p.mono")).toBe("python, release diario@0.3.1, production");
    expect((p.doc.querySelector("#errors pre")!.textContent ?? "").split("\n")).toEqual([
      "summarize  diario/ai/summarize.py:17",
      "on_click  diario/ui/bubble.py:41",
      "exec  PySide6/QtCore.py:12  (library)",
    ]);
    expect(p.hidden("errors0")).toBe(true);
    // an app with errors is not called healthy, and the overview does not say nothing broke
    expect(p.text("#verdictt")).toBe("Needs attention");
    expect(p.text("#verdicts")).toBe("1 error in the last 7 days");
    expect(p.text("#advn")).toBe("To fix");
    expect(p.text("#advisor")).toBe("1 error in the last 7 days, listed under Errors.");
    // errors are never counted as problems
    expect(p.text("#c-trend")).toBe("0");
    p.close();
  });

  it("Free sees how many errors there were and which plan lists them; an app with none has no Errors section and is still Healthy", async () => {
    const st = await reported();
    const free = await render(stripProblems(st, problemsLock("https://genclass.dev/account/billing")));
    expect(free.hidden("errors-s")).toBe(false);
    expect(free.text("#errorsn")).toBe("1 error in the last 7 days");
    expect(free.doc.querySelectorAll("#errors article")).toHaveLength(0);
    expect(free.hidden("errors0")).toBe(false);
    expect(free.text("#errors0")).toMatch(/^Each error's message, place and stack trace come with [\w ]+\.$/);
    free.close();

    const none = await render({ ...st, totals: { ...st.totals, errors: 0 }, errors: [] });
    expect(none.hidden("errors-s")).toBe(true);
    expect(none.text("#verdictt")).toBe("Healthy");
    expect(none.text("#advisor")).toBe("Nothing broke in the last 7 days.");
    none.close();

    // no error since is good news for an app with no web page: it is not told that its site is down
    const w = await world();
    await w.gz(oneError());
    const later = await stats(w.sql.api, await w.project(), "7d", new Date(NOW.getTime() + 20 * 86_400_000));
    expect(later).not.toHaveProperty("silent");
    expect(later.good?.next ?? "").not.toContain("Check that your site is up");
    const calm = await render(later);
    expect(calm.text("#advisor")).toBe("Nothing broke in the last 7 days.");
    calm.close();
  });

  it("the DSN: Settings shows it with the project key where Sentry's public key goes, on this collector's own origin; the first screen points there", async () => {
    const st = await reported();
    const p = await render({ ...st, lastEvent: null });
    expect(p.text("#sdsn")).toBe(`https://${st.token}@genclass.dev/1`);
    expect(p.doc.querySelector('[data-target="sdsn"]')!.getAttribute("data-copy")).toBe(`https://${st.token}@genclass.dev/1`);
    expect(p.text("#nodata .fine")).toContain("Give its Sentry SDK this project's DSN");
    expect(p.doc.querySelector('#nodata .fine a[data-goto="keys"]')).not.toBeNull();
    p.close();
    // a self-hosted collector names itself
    const own = dashboardPage("n", { name: "a", token: st.token, created: "", lastEvent: null }, { endpoint: "http://localhost:8787/v1/events" });
    expect(own).toContain(`<code id="sdsn">http://${st.token}@localhost:8787/1</code>`);
  });
});
