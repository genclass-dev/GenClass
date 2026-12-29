-- Monitors (the check-ins of scheduled jobs and uptime checks) and release health (docs/platform/PROTOCOL.md 2.5 and
-- 2.6). Written by src/platform/monitors.ts and src/platform/releases.ts. Every table is keyed by the app's project
-- key (token) and holds only what src/platform/model.ts kept of a record, plus an uptime check's own settings and a
-- release's deploy mark. Retention runs in the daily sweep (sweepMonitorRows, sweepReleases); forgetMonitors and
-- forgetReleases delete an app's rows when the app is deleted.
--
-- monitors: one row per scheduled job that sent a check-in (kind 'cron', at most 100 per app) and per uptime check
-- the account saved (kind 'uptime', at most 10 per app). Holds the schedule, the state and when the next run or
-- request is due. A job with no schedule and one that stopped being expected (30 expected runs in a row with no
-- check-in) is deleted after the retention days with no check-in; an uptime check stays until it is deleted.
CREATE TABLE IF NOT EXISTS monitors (
  token TEXT NOT NULL, -- the app's project key
  slug TEXT NOT NULL, -- the job's name from its check-ins, or an uptime check's name made from its address
  kind TEXT NOT NULL, -- 'cron' (a scheduled job) or 'uptime' (an address GenClass requests)
  created TEXT NOT NULL, -- ISO time of the first check-in, or of the save of an uptime check
  updated TEXT NOT NULL, -- ISO time of the last check-in, missed run, request or change of settings
  schedule_type TEXT, -- 'crontab' or 'interval'; NULL: no schedule is known, so no run is expected
  schedule_value TEXT, -- the crontab line, or the interval's number
  schedule_unit TEXT, -- an interval's unit: minute, hour, day, week or month
  timezone TEXT, -- the IANA zone a crontab line is read in; NULL: UTC
  margin_min INTEGER, -- minutes a start may be late before the run counts as missed; NULL: 5
  max_runtime_min INTEGER, -- minutes a run may take before it counts as timed out; NULL: 30
  url TEXT, -- uptime: the address that is requested
  interval_min INTEGER, -- uptime: minutes between two requests, 1 to 60
  state TEXT NOT NULL, -- ok, failing, missed, down or unknown
  was TEXT NOT NULL, -- the state before the last write; the write that changes the state reads it back
  since TEXT NOT NULL, -- ISO time the state began
  fails INTEGER NOT NULL DEFAULT 0, -- cron: failed or timed-out runs in a row; uptime: failed requests in a row
  misses INTEGER NOT NULL DEFAULT 0, -- cron: expected runs in a row with no check-in
  next_at TEXT, -- cron: ISO time of the next expected start; NULL: none is expected
  due_at TEXT, -- cron: next_at plus the margin, when the run counts as missed; uptime: the next request; NULL: nothing is due
  last_at TEXT, -- cron: ISO time of the newest check-in; uptime: of the last request
  last_status TEXT, -- the newest check-in's status (in_progress, ok, error) or the last request's outcome (ok, error)
  last_ms INTEGER, -- its duration in milliseconds
  PRIMARY KEY (token, slug)
) WITHOUT ROWID;
-- the minute sweep reads due jobs and due uptime checks each on their own, so checks waiting for a request never hold
-- up the jobs
CREATE INDEX IF NOT EXISTS monitors_kind_due ON monitors (kind, due_at) WHERE due_at IS NOT NULL;
-- the minute cron's read of what went wrong in the last hours, for a problem nobody was told of (alerts.ts resendAlerts)
CREATE INDEX IF NOT EXISTS monitors_trouble ON monitors (since) WHERE state IN ('failing', 'missed', 'down');

-- monitor_runs: the last 30 runs of a job and the last 30 requests of an uptime check, for the strip chart. A run that
-- was expected and did not start is a row too (status 'missed'). Trimmed to 30 per monitor by the write that adds a
-- row, deleted with the monitor, and after the retention days.
CREATE TABLE IF NOT EXISTS monitor_runs (
  token TEXT NOT NULL, -- the app's project key
  slug TEXT NOT NULL, -- the monitor
  id TEXT NOT NULL, -- the check-in's id (hex); else made from the time: 't' a run, 'm' a missed run, 'p' a request
  at TEXT NOT NULL, -- ISO time the run started, was expected, or the request was sent
  status TEXT NOT NULL, -- in_progress, ok, error, missed or timeout
  ms INTEGER, -- how long the run or the request took, in milliseconds
  code INTEGER, -- uptime: the HTTP status of the answer, 0 with no answer
  deadline TEXT, -- a run in progress: the ISO time it counts as timed out
  PRIMARY KEY (token, slug, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS monitor_runs_recent ON monitor_runs (token, slug, at);
CREATE INDEX IF NOT EXISTS monitor_runs_open ON monitor_runs (deadline) WHERE status = 'in_progress';

-- releases: the releases an app's records named or a deploy mark gave, at most 200 per app (a new one replaces the one
-- seen longest ago, with its sessions), at most 30 new names a UTC day. Deleted after the retention days with no record.
-- releases_age finds the one seen longest ago.
CREATE TABLE IF NOT EXISTS releases (
  token TEXT NOT NULL, -- the app's project key
  release TEXT NOT NULL, -- the release's name as the SDK gave it, cleaned
  first_seen TEXT NOT NULL, -- ISO time of the first record or deploy mark that named it
  last_seen TEXT NOT NULL, -- ISO time of the last one (moved at most once a minute)
  deployed_at TEXT, -- ISO time of an explicit deploy mark; NULL: none was given
  environment TEXT, -- the environment of the last record that named one
  PRIMARY KEY (token, release)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS releases_age ON releases (token, last_seen);

-- release_sessions: sessions per release, UTC day and outcome: what crash-free shares are made from. Sessions of a
-- record with no release count under '(none)'. Deleted after the retention days, and with their release.
-- release_sessions_day reads one app's days in a window.
CREATE TABLE IF NOT EXISTS release_sessions (
  token TEXT NOT NULL, -- the app's project key
  release TEXT NOT NULL, -- the release, or '(none)'
  day TEXT NOT NULL, -- YYYY-MM-DD (UTC)
  status TEXT NOT NULL, -- ok, errored, crashed or abnormal
  count INTEGER NOT NULL, -- sessions that ended this way
  PRIMARY KEY (token, release, day, status)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS release_sessions_day ON release_sessions (token, day);

-- release_hours: sessions per release and UTC hour, every outcome together: what a release's share of the last 24
-- hours (its adoption) is made from. Deleted after 48 hours, and with their release.
CREATE TABLE IF NOT EXISTS release_hours (
  token TEXT NOT NULL, -- the app's project key
  release TEXT NOT NULL, -- the release, or '(none)'
  hour TEXT NOT NULL, -- YYYY-MM-DDTHH (UTC)
  count INTEGER NOT NULL, -- sessions of every outcome
  PRIMARY KEY (token, release, hour)
) WITHOUT ROWID;
