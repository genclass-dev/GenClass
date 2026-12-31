// GenClass for Shopify: the theme embed's consent script (shopify-app/extensions/genclass/assets/genclass.js) and the
// embed's Liquid, read as text. The script runs here against a stand-in page: the runtime's switches and Shopify's
// Customer Privacy API are fakes that record what was called.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SHOPIFY_IGNORE } from "../src/connect-ways.js";
import { PRODUCT_SCOPE } from "../src/shopify/products.js";

const ASSET = readFileSync(new URL("../../shopify-app/extensions/genclass/assets/genclass.js", import.meta.url), "utf8");
const LIQUID = readFileSync(new URL("../../shopify-app/extensions/genclass/blocks/genclass.liquid", import.meta.url), "utf8");
const TOML = readFileSync(new URL("../../shopify-app/shopify.app.toml", import.meta.url), "utf8");

interface Page {
  calls: string[];
  fire(detail: Record<string, boolean>): void;
  bodyMasked(): boolean;
}

function run(o: { attrs?: Record<string, string>; runtime?: boolean; shopify?: "none" | "no-api" | "allowed" | "denied" | "error" }): Page {
  const calls: string[] = [];
  const listeners: ((e: { detail: Record<string, boolean> }) => void)[] = [];
  const attrs = { "data-watch": "on", "data-analytics": "on", "data-mask": "off", ...(o.attrs ?? {}) };
  let masked = false;
  const sw = (name: string) => ({ start: () => (calls.push(`${name}.start`), true), stop: () => calls.push(`${name}.stop`) });
  const win: Record<string, unknown> = {};
  if (o.runtime !== false) win.GenClass = { runtime: { watch: sw("watch"), analytics: sw("analytics") } };
  const mode = o.shopify ?? "allowed";
  if (mode !== "none") {
    const cp = { analyticsProcessingAllowed: () => mode === "allowed" };
    win.Shopify =
      mode === "no-api"
        ? {}
        : {
            loadFeatures: (features: { name: string; version: string }[], cb: (err?: unknown) => void) => {
              calls.push(`load:${features[0]!.name}@${features[0]!.version}`);
              if (mode === "error") return cb(new Error("blocked"));
              (win.Shopify as Record<string, unknown>).customerPrivacy = cp;
              cb();
            },
          };
  }
  const doc = {
    currentScript: { getAttribute: (k: string) => (attrs as Record<string, string>)[k] ?? null },
    body: { setAttribute: (k: string) => (masked = k === "data-genclass-mask") },
    addEventListener: (type: string, fn: (e: { detail: Record<string, boolean> }) => void) => {
      if (type === "visitorConsentCollected") listeners.push(fn);
    },
  };
  new Function("window", "document", ASSET)(win, doc);
  return { calls, fire: (detail) => listeners.forEach((f) => f({ detail })), bodyMasked: () => masked };
}

describe("GenClass for Shopify: the theme embed's consent script", () => {
  it("starts recordings and analytics once Shopify says analytics are allowed (Customer Privacy API 1.0)", () => {
    const p = run({});
    expect(p.calls).toEqual(["load:consent-tracking-api@1.0", "analytics.start", "watch.start"]);
  });

  it("waits for consent, starts when the shopper allows analytics and stops when they withdraw it", () => {
    const p = run({ shopify: "denied" });
    expect(p.calls).toEqual(["load:consent-tracking-api@1.0"]);
    p.fire({ analyticsAllowed: true, marketingAllowed: false });
    expect(p.calls.slice(1)).toEqual(["analytics.start", "watch.start"]);
    p.fire({ analyticsAllowed: false });
    expect(p.calls.slice(3)).toEqual(["analytics.stop", "watch.stop"]);
  });

  it("starts nothing when the consent API fails to load, and only what the store chose", () => {
    expect(run({ shopify: "error" }).calls).toEqual(["load:consent-tracking-api@1.0"]);
    expect(run({ attrs: { "data-watch": "off" } }).calls).toEqual(["load:consent-tracking-api@1.0", "analytics.start"]);
    expect(run({ attrs: { "data-watch": "off", "data-analytics": "off" } }).calls).toEqual([]);
    expect(run({ runtime: false }).calls).toEqual([]);
  });

  it("starts as any install does on a store with no consent framework, and masks all text when asked", () => {
    expect(run({ shopify: "none" }).calls).toEqual(["analytics.start", "watch.start"]);
    const m = run({ attrs: { "data-mask": "on" } });
    expect(m.bodyMasked()).toBe(true);
    expect(run({}).bodyMasked()).toBe(false);
  });
});

describe("GenClass for Shopify: the embed and the app configuration", () => {
  it("loads the runtime from the metafield with recordings and analytics off, never in the theme editor", () => {
    expect(LIQUID).toContain("app.metafields.genclass.config.value");
    expect(LIQUID).toContain("unless request.design_mode");
    expect(LIQUID).toMatch(/data-watch="off"\s+data-analytics="off"/);
    expect(LIQUID).toContain('integrity="{{ gc.sri | escape }}"');
    const schema = JSON.parse(/\{% schema %\}([\s\S]*?)\{% endschema %\}/.exec(LIQUID)![1]!);
    expect(schema).toMatchObject({ name: "GenClass", target: "head" });
  });

  // the owner, 2026-12-21: "ignore Shopify's own background calls" (a slow otlp-http-production.shopifysvc.com metrics
  // call made the test store's dashboard say Critical, 2026-12-30)
  describe("leaves Shopify's own background calls alone", () => {
    const scripts = [...LIQUID.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
    const configure = (before?: unknown, endpoint?: string): Record<string, any> => {
      const win: Record<string, any> = before === undefined ? {} : { GENCLASS_CONFIG: before };
      new Function("window", scripts[0]!)(win);
      if (endpoint) new Function("window", scripts[1]!.replace("{{ gc.endpoint | json }}", JSON.stringify(endpoint)))(win);
      return win.GENCLASS_CONFIG;
    };

    it("with the same list as a store set up by hand, set before the runtime loads", () => {
      expect(configure()).toEqual({ requests: { ignore: SHOPIFY_IGNORE } });
      expect(LIQUID.indexOf("requests:")).toBeGreaterThan(LIQUID.indexOf("gc.token != blank"));
      expect(LIQUID.indexOf("requests:")).toBeLessThan(LIQUID.indexOf('src="{{ gc.src | escape }}"'));
    });

    it("keeping what the theme's own config says, and the collector's address when it is not genclass.dev", () => {
      const own = { mode: "observe", requests: { ignore: ["/apps/reviews"], protect: ["preset:payments"] } };
      expect(configure(own, "https://dev.genclass.dev/api/v1/events")).toEqual({
        mode: "observe",
        requests: { ignore: [...SHOPIFY_IGNORE, "/apps/reviews"], protect: ["preset:payments"] },
        telemetry: { endpoint: "https://dev.genclass.dev/api/v1/events" },
      });
      expect(own.requests.ignore).toEqual(["/apps/reviews"]);
      expect(configure({ requests: { ignore: "/apps/chat" } }).requests.ignore).toEqual([...SHOPIFY_IGNORE, "/apps/chat"]);
    });
  });

  it("declares genclass.dev as the storefront's only server, products as its one scope, and the compliance webhooks", () => {
    expect(TOML).toContain('allowed_sources = ["https://genclass.dev"]');
    expect(TOML).toContain(`scopes = "${PRODUCT_SCOPE}"`);
    expect(TOML).toContain('compliance_topics = ["customers/data_request", "customers/redact", "shop/redact"]');
    expect(TOML).toContain('application_url = "https://genclass.dev/shopify"');
    expect(TOML).toContain('api_version = "2026-10"');
  });
});
