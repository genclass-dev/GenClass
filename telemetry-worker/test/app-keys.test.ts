// An app's extra keys (migration 0022, src/dashboard.ts canonicalToken, src/collector.ts ingest): a batch that carries
// one is counted on the app it belongs to, as if it carried the app's own key; an unknown key is still not counted; an
// app's own key wins over an extra key with the same value; deleting the app deletes its extra keys.
import { beforeEach, describe, expect, it } from "vitest";
import { canonicalToken, resetTokenCache } from "../src/dashboard.js";
import { call, createApp, now, resetClock, sendBatch, setup, signedIn } from "./account-helpers.js";

const page = (route: string): Record<string, unknown> => ({ t: "session", seq: 0, at: 0, host: "shop.example", route, effectiveMode: "observe" });

const OLD = "gc_OLDKEYOLDKEYOLDKEYOLDKEY0".slice(0, 25);

const loads = (sql: ReturnType<typeof setup>["sql"], token: string): number =>
  Number((sql.db.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM daily WHERE token = ? AND metric = 'sessions' AND key = ''").get(token) as { n: number }).n);

beforeEach(() => {
  resetClock();
  resetTokenCache();
});

describe("extra keys of an app (migration 0022)", () => {
  it("a batch with an app's extra key is counted on that app; an unknown key is not", async () => {
    const { env, sql } = setup();
    const { cookie } = await signedIn(env);
    const app = await createApp(env, cookie, "Glyco site");
    expect(OLD).toMatch(/^gc_[A-Za-z0-9]{22}$/);
    sql.db.prepare("INSERT INTO app_keys (token, project_token, created) VALUES (?, ?, ?)").run(OLD, app.token, now().toISOString());
    await sendBatch(env, app.token, [page("/")], { sid: "aaaaaaaaaaaa" });
    await sendBatch(env, OLD, [page("/pricing")], { sid: "bbbbbbbbbbbb" });
    await sendBatch(env, "gc_UNKNOWNUNKNOWNUNKNOWN0".slice(0, 25), [page("/")], { sid: "cccccccccccc" });
    expect(loads(sql, app.token)).toBe(2);
    expect(loads(sql, OLD)).toBe(0);
    expect(await canonicalToken(env.DB!, OLD, now().getTime())).toBe(app.token);
    // the dashboard shows both pages under the one app
    const routes = sql.db.prepare("SELECT key FROM daily WHERE token = ? AND metric = 'page_route' ORDER BY key").all(app.token) as { key: string }[];
    expect(routes.map((r) => r.key)).toEqual(["/", "/pricing"]);
  });

  it("an app's own key wins over an extra key with the same value, and a key whose app is gone counts nowhere", async () => {
    const { env, sql } = setup();
    const { cookie } = await signedIn(env);
    const a = await createApp(env, cookie, "A");
    const b = await createApp(env, cookie, "B");
    sql.db.prepare("INSERT INTO app_keys (token, project_token, created) VALUES (?, ?, ?)").run(b.token, a.token, now().toISOString());
    expect(await canonicalToken(env.DB!, b.token, now().getTime())).toBe(b.token);
    resetTokenCache();
    sql.db.prepare("INSERT INTO app_keys (token, project_token, created) VALUES (?, ?, ?)").run(OLD, "gc_NOSUCHAPPNOSUCHAPPNOSU", now().toISOString());
    expect(await canonicalToken(env.DB!, OLD, now().getTime())).toBeNull();
  });

  it("deleting the app deletes its extra keys, and the key stops counting at once", async () => {
    const { env, sql } = setup();
    const { cookie } = await signedIn(env);
    const app = await createApp(env, cookie, "Shop");
    sql.db.prepare("INSERT INTO app_keys (token, project_token, created) VALUES (?, ?, ?)").run(OLD, app.token, now().toISOString());
    await sendBatch(env, OLD, [page("/")]);
    expect(loads(sql, app.token)).toBe(1);
    const del = await call(env, "DELETE", `/api/account/projects/${app.id}`, { body: { confirm: "delete" }, cookie });
    expect(del.status).toBe(204);
    expect(sql.db.prepare("SELECT COUNT(*) AS n FROM app_keys").get()).toEqual({ n: 0 });
    expect(await canonicalToken(env.DB!, OLD, now().getTime())).toBeNull();
  });

  it("a deleted app's own key does not count on another account's app, and still does on the same account's (a merge)", async () => {
    for (const whole of [false, true]) {
      resetTokenCache();
      const { env, sql } = setup();
      const ada = await signedIn(env);
      const bob = await signedIn(env, "bob@example.com");
      const old = await createApp(env, ada.cookie, "Old");
      const merged = await createApp(env, ada.cookie, "Merged");
      const kept = await createApp(env, ada.cookie, "Kept");
      const bobs = await createApp(env, bob.cookie, "Bob's");
      const add = sql.db.prepare("INSERT INTO app_keys (token, project_token, created) VALUES (?, ?, ?)");
      add.run(old.token, bobs.token, now().toISOString());
      add.run(merged.token, kept.token, now().toISOString());
      add.run(OLD, bobs.token, now().toISOString());
      const gone = whole ? ["/api/account"] : [`/api/account/projects/${old.id}`, `/api/account/projects/${merged.id}`];
      for (const path of gone) expect((await call(env, "DELETE", path, { body: { confirm: "delete" }, cookie: ada.cookie })).status).toBe(204);
      const at = now().getTime();
      expect(await canonicalToken(env.DB!, old.token, at)).toBeNull();
      expect(await canonicalToken(env.DB!, merged.token, at)).toBe(whole ? null : kept.token);
      expect(await canonicalToken(env.DB!, OLD, at)).toBe(bobs.token);
      const left = (sql.db.prepare("SELECT token FROM app_keys ORDER BY token").all() as { token: string }[]).map((x) => x.token);
      expect(left).toEqual((whole ? [OLD] : [OLD, merged.token]).sort());
    }
  });

  it("an app that stays behind with its private link keeps no key of the account's other apps", async () => {
    const { env, sql } = setup();
    const { cookie } = await signedIn(env);
    const live = await createApp(env, cookie, "Live");
    const kept = await createApp(env, cookie, "Kept");
    sql.db.prepare("UPDATE projects SET private_link = 1 WHERE id = ?").run(kept.id);
    const add = sql.db.prepare("INSERT INTO app_keys (token, project_token, created) VALUES (?, ?, ?)");
    add.run(live.token, kept.token, now().toISOString());
    add.run(OLD, kept.token, now().toISOString());
    expect((await call(env, "DELETE", "/api/account", { body: { confirm: "delete" }, cookie })).status).toBe(204);
    expect(await canonicalToken(env.DB!, live.token, now().getTime())).toBeNull();
    expect(await canonicalToken(env.DB!, OLD, now().getTime())).toBe(kept.token);
  });

  it("a delete that fails changes nothing: the app or the account stays, and so do the extra keys", async () => {
    for (const whole of [false, true]) {
      const { env, sql } = setup();
      const { cookie } = await signedIn(env);
      const app = await createApp(env, cookie, "Shop");
      sql.db.prepare("INSERT INTO app_keys (token, project_token, created) VALUES (?, ?, ?)").run(OLD, app.token, now().toISOString());
      sql.db.exec("CREATE TRIGGER busy BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT, 'busy'); END");
      const path = whole ? "/api/account" : `/api/account/projects/${app.id}`;
      const res = await call(env, "DELETE", path, { body: { confirm: "delete" }, cookie }).then((r) => r.status, () => 500);
      expect(res).toBeGreaterThanOrEqual(500);
      expect(sql.db.prepare("SELECT token, project_token FROM app_keys").all()).toEqual([{ token: OLD, project_token: app.token }]);
      expect(sql.db.prepare("SELECT COUNT(*) AS n FROM projects").get()).toEqual({ n: 1 });
    }
  });

  it("a database from before the extra keys still deletes an app and an account", async () => {
    for (const whole of [false, true]) {
      const { env, sql } = setup();
      const { cookie } = await signedIn(env);
      const app = await createApp(env, cookie, "Shop");
      sql.db.exec("DROP TABLE app_keys");
      expect((await call(env, "DELETE", whole ? "/api/account" : `/api/account/projects/${app.id}`, { body: { confirm: "delete" }, cookie })).status).toBe(204);
      expect(sql.db.prepare("SELECT COUNT(*) AS n FROM projects").get()).toEqual({ n: 0 });
    }
  });
});
