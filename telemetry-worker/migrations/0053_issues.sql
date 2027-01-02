-- Issues: the errors an app reports, from any source (the browser runtime's monitor chunk, @genclass/node, the Python
-- package, a Sentry SDK, an OpenTelemetry exporter), grouped into kinds. Written and read by src/platform/issues.ts
-- and by nothing else. Every value comes from a record that src/platform/model.ts already cut down and scrubbed: no
-- local variables, no source lines, no request, no headers, no user.
--
-- How long rows are kept: an issue, with its counts and sample events, is deleted when it was not seen for the days
-- the daily sweep is given (sweepIssues), and with its app (forgetIssues). An issue's hourly counts are kept 48 hours
-- and its daily counts 30 days (deleted by its next event and by the daily sweep); an issue keeps its latest 5 sample
-- events. An app has at most 400 issues.
--
-- One row per kind of error of an app. The id is the first 16 hex characters of the SHA-256 of the grouping key
-- (src/platform/issues.ts fingerprintOf): the app's own fingerprint, else the error's type and where it was raised.
CREATE TABLE IF NOT EXISTS issues (
  token             TEXT NOT NULL,                -- the app's project key
  id                TEXT NOT NULL,                -- 16 hex: SHA-256 of the grouping key, cut
  title             TEXT NOT NULL,                -- the error's type ("TypeError"), from the issue's first event
  culprit           TEXT NOT NULL,                -- where it is raised, "function (file)"; without a stack, its message with values evened out
  message           TEXT,                         -- the latest event's message, at most 300 characters, scrubbed
  level             TEXT NOT NULL,                -- the latest event's: fatal | error | warning | info | debug | trace
  handled           INTEGER,                      -- 0 once an event was not caught by the app; 1 when every one was; NULL when no SDK said
  status            TEXT NOT NULL DEFAULT 'open', -- open | resolved | ignored
  source            TEXT NOT NULL,                -- the latest event's: browser | node | python | sentry | otlp | other
  platform          TEXT,                         -- the latest event's platform name
  sdk               TEXT,                         -- the latest event's SDK, "name/version"
  service           TEXT,                         -- the latest event's service name
  release           TEXT,                         -- the latest event's release
  environment       TEXT,                         -- the latest event's environment
  first_release     TEXT,                         -- the release of the first event that named one
  releases          TEXT NOT NULL DEFAULT '[]',   -- JSON list: the 20 releases it was seen in most recently, the latest last
  first_seen        TEXT NOT NULL,                -- ISO time the collector received its first event
  last_seen         TEXT NOT NULL,                -- ISO time the collector received its latest event
  events            INTEGER NOT NULL DEFAULT 0,   -- events since first_seen
  sessions          INTEGER NOT NULL DEFAULT 0,   -- page loads or requests it was the first error of its kind in
  resolved_at       TEXT,                         -- ISO time it was last resolved; NULL once it is set open or ignored by hand
  resolved_by       TEXT,                         -- user | auto (the sweep, after 14 days without an event)
  resolved_release  TEXT,                         -- the release the person named as holding the fix
  resolved_releases TEXT NOT NULL DEFAULT '[]',   -- JSON list: `releases` at the resolve; an event of one of them is no regression
  regressed_at      TEXT,                         -- ISO time an event last set it open again after a resolve
  regressions       INTEGER NOT NULL DEFAULT 0,   -- how many times that happened
  PRIMARY KEY (token, id)
) WITHOUT ROWID;
-- the daily sweep: issues not seen for a number of days, across apps
CREATE INDEX IF NOT EXISTS issues_last_seen ON issues (last_seen);
-- an app's issues of one status (the list, the summary's counts); changes only when a status does
CREATE INDEX IF NOT EXISTS issues_status ON issues (token, status);

-- An issue's events and affected sessions per UTC hour (kept 48 hours: the last 24 hours) and per UTC day (kept 30
-- days: the trend and the last 7 days). Counters only add (ON CONFLICT DO UPDATE), so requests at the same time add up.
CREATE TABLE IF NOT EXISTS issue_counts (
  token    TEXT NOT NULL,              -- the app's project key
  id       TEXT NOT NULL,              -- the issue
  bucket   TEXT NOT NULL,              -- YYYY-MM-DD for a day, YYYY-MM-DDTHH for an hour (UTC, by the collector's clock)
  events   INTEGER NOT NULL DEFAULT 0, -- events received in the bucket
  sessions INTEGER NOT NULL DEFAULT 0, -- of them, the first of their kind in a page load or request
  PRIMARY KEY (token, id, bucket)
) WITHOUT ROWID;

-- An issue's latest 5 events as samples: what src/platform/model.ts kept of each (frames, breadcrumbs, route, trace
-- and recording ids, source-map debug ids). A row can be 16 KB, so the table keeps its rowid.
CREATE TABLE IF NOT EXISTS issue_events (
  token    TEXT NOT NULL,              -- the app's project key
  issue_id TEXT NOT NULL,              -- the issue
  id       TEXT NOT NULL,              -- 16 hex: SHA-256 of `data`, cut; the same event sent twice is one row
  at       TEXT NOT NULL,              -- ISO time the collector received it
  seq      INTEGER NOT NULL DEFAULT 0, -- its place in the request it came in
  data     TEXT NOT NULL,              -- JSON, at most 16 KB: ts, type, message, level, handled, release, environment, route, traceId, spanId, rec, recAt, frames, crumbs, debugIds
  PRIMARY KEY (token, issue_id, id)
);

-- Per app, the events of new kinds that arrived while the app already had 400 issues: counted here, not stored.
CREATE TABLE IF NOT EXISTS issue_overflow (
  token    TEXT NOT NULL PRIMARY KEY,  -- the app's project key
  events   INTEGER NOT NULL DEFAULT 0, -- events not stored
  first_at TEXT NOT NULL,              -- ISO time of the first one
  last_at  TEXT NOT NULL               -- ISO time of the latest one
) WITHOUT ROWID;
