// Cyber Safe through the collector's own request handler (CONTRACT: account routes), with the feeds stubbed.
import { afterEach, describe, expect, it, vi } from "vitest";
import { call, createApp, setup, signedIn } from "./account-helpers.js";

const KEV = { vulnerabilities: [{ cveID: "CVE-2026-0001", vendorProject: "Fortinet", product: "FortiOS", vulnerabilityName: "FortiOS overflow", dateAdded: "2026-12-01" }] };

describe("Cyber Safe routes: /api/account/projects/<id>/cyber and /api/cyber/check", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("needs the owner's sign-in, saves the stack, and checks it", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(KEV)));
    const w = setup();
    const a = await signedIn(w.env, "ada@example.com");
    const b = await signedIn(w.env, "bea@example.com");
    const app = await createApp(w.env, a.cookie, "Shop");
    const path = `/api/account/projects/${app.id}/cyber`;
    expect((await call(w.env, "GET", path)).status).toBe(401);
    expect((await call(w.env, "GET", path, { cookie: b.cookie })).status).toBe(404);
    const put = await call(w.env, "PUT", path, { cookie: a.cookie, body: { stack: "Fortinet FortiOS 7.4.6" } });
    expect(put.status).toBe(200);
    const got = (await (await call(w.env, "GET", path, { cookie: a.cookie })).json()) as any;
    expect(got.stack).toBe("Fortinet FortiOS 7.4.6");
    expect(got.findings.map((f: any) => [f.id, f.kind, f.band])).toEqual([["CVE-2026-0001", "exploited", "Act now"]]);
    expect((await call(w.env, "PUT", path, { cookie: a.cookie, origin: "https://evil.example", body: { stack: "x" } })).status).toBe(403);
  });

  it("answers the public check without an account", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify(KEV)));
    const w = setup();
    const r = await call(w.env, "POST", "/api/cyber/check", { body: { stack: "Fortinet FortiOS" } });
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).findings).toHaveLength(1);
  });
});
