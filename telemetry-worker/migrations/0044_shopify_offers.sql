-- GenClass for Shopify: a store's own price (src/shopify/billing.ts CUSTOM). GenClass sets it on genclass.dev/admin
-- after talking with the store; the store sees it only in its own app (Home) and accepts it on Shopify's approval page,
-- and Shopify bills it every 30 days. Nothing is charged by setting it. A pilot (free, full access for a time) needs no
-- column here: it is GenClass's grant on the store's app (projects.comp_until, comp_plan, migration 0016).
-- Additive only; until it is applied the app shows no offer and /admin cannot set one.
-- Apply before deploying the worker that reads it:
--   npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote

ALTER TABLE shopify_shops ADD COLUMN offer_cents INTEGER;   -- US cents every 30 days; NULL: no offer
ALTER TABLE shopify_shops ADD COLUMN offer_days INTEGER;    -- free days before Shopify's first charge (0 for none)
ALTER TABLE shopify_shops ADD COLUMN offer_at TEXT;         -- when the offer was set (ISO)
