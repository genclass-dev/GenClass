-- An app's settings for the platform (src/platform/upstream.ts; src/platform/api.ts reads and changes them), one row
-- per app, made the first time one is set:
--   - the app's own Sentry DSN, which each Sentry envelope GenClass accepts from the app is passed on to unchanged
--     (src/platform/sentry-tee.ts), sealed with INTEGRATIONS_KEY like forwarding's settings (src/forward.ts
--     sealConfig) and never stored in the clear; its host and project id are kept beside it for the masked view (the
--     DSN's key is never shown again); the account that saved it (copies go, and the setting is shown, only while the
--     app is still that account's: an app moved to another account (src/move.ts) stops passing envelopes on to the old
--     owner's Sentry); when a copy last reached Sentry and why the last one that failed did;
--   - when the app's rows of `errors` (migration 0026: errors a Sentry SDK sent before the issues engine) were copied
--     into issues (src/platform/issues.ts backfillFromErrors), so that runs once per app.
-- Deleted with the app (src/platform/lifecycle.ts forgetPlatform, through upstream.ts forgetPlatformSettings).
CREATE TABLE IF NOT EXISTS platform_settings (
  token             TEXT NOT NULL PRIMARY KEY,  -- the app's project key (its canonical one)
  upstream          TEXT,                       -- the Sentry DSN, sealed: "v1.<iv>.<ciphertext>"; NULL: none
  upstream_account  TEXT,                       -- the account that saved it (the app's owner then)
  upstream_host     TEXT,                       -- the DSN's host, for the masked view
  upstream_project  TEXT,                       -- the DSN's project id, for the masked view
  upstream_set      TEXT,                       -- ISO time the DSN was saved
  upstream_sent     TEXT,                       -- ISO time a copy last reached Sentry (2xx); written at most once a minute
  upstream_error    TEXT,                       -- why the last copy that failed did, a sentence for the app's owner
  upstream_error_at TEXT,                       -- ISO time of that failure
  backfilled        TEXT                        -- ISO time `errors` was copied into issues; NULL: not yet
) WITHOUT ROWID;
