-- Errors from apps with no web page, which send them through a Sentry SDK (src/sentry.ts; POST /api/<number>/envelope/
-- with the app's project key as the DSN's key): one row per kind of error, a kind being its type and the place it was
-- raised, holding the latest one's message and stack as src/sentry.ts cut them down and scrubbed them (no local
-- variables, no source lines, no abs_path, no user, no request). How many there were, and when, is in daily and
-- hourly (the metrics errors, error_type and error_issue: type TAB place). At most 200 kinds per app (dashboard.ts
-- ERROR_KINDS); a kind not seen for 90 days is deleted by the daily sweep on every plan (dashboard.ts retention), and
-- all of an app's with the app.
--
-- No number is skipped by mistake: 0023 belongs to an unmerged branch (feat/partner-api).
CREATE TABLE errors (
  token       TEXT NOT NULL,
  type        TEXT NOT NULL,     -- the exception's type ("ValueError"), or "Message" for a message with no exception
  place       TEXT NOT NULL,     -- "function (file)"; for a message, its text before values were filled in; "(unknown)"
  message     TEXT,              -- the latest one's, at most 200 characters, scrubbed (src/sentry.ts scrub)
  level       TEXT,              -- fatal | error | warning | info | debug
  handled     INTEGER,           -- 0 when the app did not catch it; NULL when the SDK did not say
  stack       TEXT,              -- JSON: the latest one's frames, the caller first: [{ fn, file, line, app }], at most 30
  platform    TEXT,
  sdk         TEXT,
  release     TEXT,
  environment TEXT,
  first_seen  TEXT NOT NULL,     -- ISO times the collector received the first and the latest one
  last_seen   TEXT NOT NULL,
  PRIMARY KEY (token, type, place)
);
CREATE INDEX errors_token_last ON errors (token, last_seen);
CREATE INDEX errors_last ON errors (last_seen);
