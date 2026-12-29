-- GenClass for Shopify (src/shopify/*): one row per store that installed the Shopify app.
-- Additive only. The store's GenClass app is an ordinary row in `projects` (made on the first open, no account),
-- so its dashboard, recordings, heatmap and Live Watch are the ones every app has. What is secret here is sealed
-- with INTEGRATIONS_KEY (AES-GCM, src/shopify/session.ts), so the database alone opens neither the store's Admin API
-- nor its dashboard: the private dashboard link (the projects row keeps only its hash, migration 0001) and the
-- Shopify access and refresh tokens.
-- Apply before deploying the worker that reads it:
--   npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote

CREATE TABLE IF NOT EXISTS shopify_shops (
  shop            TEXT PRIMARY KEY,        -- <name>.myshopify.com, lower case
  token           TEXT NOT NULL,           -- the store's GenClass app (projects.token)
  link            TEXT NOT NULL,           -- that app's private dashboard secret, sealed
  access          TEXT,                    -- the offline Admin API token, sealed; NULL once the app is uninstalled
  access_expires  TEXT,                    -- ISO time, for an expiring offline token; NULL: it does not expire
  refresh         TEXT,                    -- the refresh token of an expiring offline token, sealed
  refresh_expires TEXT,
  scopes          TEXT,                    -- the scopes Shopify granted, as it returned them
  name            TEXT,                    -- the store's name, for pages
  domain          TEXT,                    -- the store's primary domain host, for links and the security check
  settings        TEXT NOT NULL DEFAULT '{}', -- what the runtime does on the storefront (src/shopify/store.ts Settings)
  pushed          TEXT,                    -- the runtime version last written to the store's app metafield
  connect_hash    TEXT,                    -- SHA-256 of the one-time code that adds the app to a GenClass account
  connect_expires TEXT,
  installed       TEXT NOT NULL,           -- the first install
  uninstalled     TEXT,                    -- set by app/uninstalled, cleared by the next install
  updated         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS shopify_shops_token ON shopify_shops (token);
CREATE INDEX IF NOT EXISTS shopify_shops_connect ON shopify_shops (connect_hash);
