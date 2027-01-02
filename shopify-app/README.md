# GenClass for Shopify

A Shopify app that puts GenClass on a store in two clicks: install it, press **Turn on GenClass**, press Save in the
theme editor. The store gets everything GenClass has, inside its Shopify admin: problems found and fixed while
shoppers shop (heal mode by default), layout checks, recordings, Live Watch, the heatmap, visitor analytics and funnels,
speed and errors, its products with the problems on each one's page, a security check of the store's pages, and Cluks, who goes through the recordings and walks the owner through the fixes
beside the live screens. No account, no key to paste, no code.

## How it is built

| part | where | what |
|---|---|---|
| The app | `telemetry-worker/src/shopify/` on the collector, at `genclass.dev/shopify` | Shopify sign-in (session tokens, token exchange for an expiring offline token), the store's GenClass app made on first open, the admin pages (App Bridge + Polaris web components), the API they call, webhooks |
| The theme app embed | `extensions/genclass/` here | `blocks/genclass.liquid` puts the runtime in `<head>` from the app metafield `genclass.config` and has it leave Shopify's own background calls alone (metrics, logs, beacons); `assets/genclass.js` starts recordings and analytics once the shopper allows analytics (Customer Privacy API) |
| The runtime's files | `genclass.dev/shopify/cdn/npm/...` | a mirror of the pinned `@genclass/runtime`, `@genclass/runtime-model` and `onnxruntime-web` files, so the app declares one origin in `[network_access]` |
| Its table | `telemetry-worker/migrations/0042_shopify.sql` | one row per store; the private dashboard link and the Shopify tokens are sealed with `INTEGRATIONS_KEY` |

What a merchant sees:

1. **Install.** Shopify installs the app (managed install, one scope: `read_products`) and opens it. The first open makes the store's
   GenClass app and writes the embed's configuration to the app metafield.
2. **Home** shows three steps: the app is made (done), **Turn on GenClass** (opens the theme editor with the embed
   switched on; App Bridge's `shopify.app.extensions()` shows when it is on), and **Open your store** (the first visit
   turns the page live on its own). Then it shows the last 7 days: page loads, problems found, fixed while shopping,
   layout issues, the store's products (read live from Shopify) with the page loads and problems on each one's page,
   what GenClass saw, links into Live Watch, Recordings, Heatmap, Problems, Visitors and Speed, and the
   security check.
3. **Live view** is the store's Live Watch screens with Cluks beside them as a layer. Cluks has already gone through the
   store's recordings: it walks the owner through each fix (what shoppers do now, one or two visits that show it,
   played right there at the moment it happens, the fix in Shopify's terms with a button to the theme editor at that
   page, a note for their theme developer), and answers questions about any screen or the visit that is playing.
4. **Dashboard** is GenClass's own dashboard for the store, framed in the admin (only this store's admin may frame it).
   **Cluks** ("Ask Cluks", bottom right on every page) knows the store's numbers, settings and Shopify: it says every
   fix the way the owner makes it in the Shopify admin and sets things up for them to approve.
5. **Settings**: Fix live / Prevent / Watch only, layout checks, recordings and Live Watch, visitor analytics, hide all
   text in recordings. Saving rewrites the metafield; the store has it on its next page load.
6. **Plan**: not in the app while it is free; Free, Grow and Scale come back with `SHOPIFY_PLANS=on` (below).

## Plans and billing

**Off since 2026-12-19**: the app is free and shows no plan or price (`SHOPIFY_PLANS` is not set on the collector), and
Cluks says there is nothing to buy. What follows is what `SHOPIFY_PLANS=on` brings back; only a store's own Custom offer
uses it today, on Shopify's own approval page.

`telemetry-worker/src/shopify/billing.ts`. An App Store app charges merchants only through Shopify (requirement 1.2),
so the app uses the Billing API: Shopify bills the store on its Shopify invoice, in the store's currency, and pays
GenClass (no revenue share on the first US$1M of lifetime app revenue, then 15%; a 2.9% processing fee on all of it).

| plan | price | GenClass limits | what the store gets |
|---|---|---|---|
| Free | $0 | Free | 5,000 recordings a month, 30 days of history, 40 Cluks answers a day |
| Grow | $25 a month or $250 a year, 7-day free trial | Solo Dev | 20,000 recordings a month, 90 days of history, 100 Cluks answers a day |
| Scale | $79 a month or $790 a year, 7-day free trial | Startup | unlimited recordings, a year of history, 250 Cluks answers a day |

Every plan has the Live view, Cluks, heatmaps, layout checks, live fixes and the security check.

- **Choosing a plan**: the Plan page asks Shopify for a subscription (`appSubscriptionCreate`, named "GenClass Grow"
  or "GenClass Scale") and opens Shopify's approval page in the whole window. Shopify sends the owner back to the Plan
  page, which reads the subscription. Free cancels the subscription at once (`appSubscriptionCancel`).
- **Where the plan lives**: the store's GenClass app row (`projects.plan`, `subscription_*`, `stripe_mode = 'shopify'`),
  the columns a Stripe-paid app has, so recordings, the dashboard's ranges and Cluks follow it. Shopify is the record:
  the Plan page, `/shopify/api/plan` and the `app_subscriptions/update` webhook write what Shopify says; uninstalling
  ends it. It never writes over an app's own Stripe plan.
- **Trial**: 7 days, once per store; days used on an earlier subscription count.
- **Test charges** (no money moves): on development stores, and on the stores `SHOPIFY_TEST_SHOPS` names
  (a collector setting: myshopify.com hosts, comma separated, or `*`). The store gets the plan, and the app's row says
  `subscription_status` `test` (or `test_trialing`): for the model calls GenClass pays for it counts as a free store.
- **Only an app in a Shopify Partner organization can charge.** An app made in a Dev Dashboard organization that
  belongs to a store gets "this application is currently owned by a Shop. It must be migrated to the Shopify partners
  area before it can create charges with the API" (seen 2026-12-19); the Plan page shows Shopify's words. Shopify has
  no way to move such an app, so since 2026-12-19 GenClass is a new app in GenClass, Inc.'s Partner organization
  (Dev Dashboard organization 256165580); the first app, in the test store's own organization, is no longer used.
  Selling also needs the organization's one-time US$19 App Store registration (Organization settings > App Store
  registration), a verified identity and public distribution on the app.

## Setup (owner steps, in order)

1. **Create the app** in the Shopify Partner Dashboard (or `npx @shopify/cli@latest app config link` from this folder,
   which creates it and writes `client_id` into `shopify.app.toml`). Name GenClass, handle `genclass`. Upload
   `app-icon.png` (the GenClass mark, 1200 px) under the app's Settings > App icon: the admin shows it in its sidebar
   and the app's title bar.
2. **Collector settings** (`telemetry-worker`):
   - `SHOPIFY_API_KEY`: the app's client id, as a var in `wrangler.toml`.
   - `SHOPIFY_API_SECRET`: `npx --yes wrangler@4 secret put SHOPIFY_API_SECRET` (the client secret).
   - `INTEGRATIONS_KEY` is already set in production (forwarding uses it).
   - Optional: `SHOPIFY_LISTING_URL` once the app is on the App Store (genclass.dev/shopify links to it).
   - Optional: `SHOPIFY_TEST_SHOPS`, the stores whose plan charges are test charges (`npx --yes wrangler@4 secret put
     SHOPIFY_TEST_SHOPS`; a secret only to keep store names out of the repository).
3. **Apply migration 0042**:
   `CLOUDFLARE_ACCOUNT_ID=... npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote`.
4. **Deploy the collector** (it adds the `genclass.dev/shopify*` route).
5. **Deploy the app and the embed**: `npm run deploy` here (`shopify app deploy`), which releases the configuration
   and the theme app extension.
6. **IP allowlist** (App Store requirement 3.1.3; without one Shopify neither lists a public app nor lets new stores
   install it, and removes it for good on 2027-01-15): Dev Dashboard > the app > Settings > IP allowlist > Create policy,
   one rule with the one address `2a06:98c0:3600::103`, "Test policy", then Enforced. That is the address every
   Cloudflare Worker's request shows to a site behind Cloudflare, Shopify's included: all 56 requests of the 30 days to
   2026-12-30 came from it, on AS132892. Cloudflare's better known AS13335 would have blocked every one.
7. **Try it on a development store**: install from the Partner Dashboard, open the app, press Turn on GenClass, Save,
   open the store.

## Local checks

- `cd telemetry-worker && npx vitest run test/shopify.test.ts test/shopify-billing.test.ts test/shopify-embed.test.ts`:
  the routes and billing with a fake Shopify, and the embed's consent script.
- `npx @shopify/cli@latest theme check --path extensions/genclass`: the embed's Liquid.
- A real install needs the collector reachable from Shopify (a tunnel to `wrangler dev`, with `AUTH_ORIGIN` set to the
  tunnel's address, which also points the runtime's mirror and endpoint there) and `application_url` changed to match
  in a development copy of this file.

## For the App Store listing

- Charges: through Shopify Billing only (Plans and billing, above); while the plans are off the
  listing says Free; with them on it must show the same three. The app never links to genclass.dev, whose pages sell GenClass's plans through
  Stripe (Shopify rejected the first submission for that, 2026-12-21): the framed dashboard hides and refuses those
  links.
- Privacy: the "GenClass for Shopify" section of PRIVACY.md (genclass.dev/privacy needs the same section).
- Compliance webhooks: `customers/data_request` and `customers/redact` have nothing to act on (nothing is kept per
  shopper); `shop/redact` deletes the store's record and, unless a GenClass account holds the store's app, the app
  and its data.
