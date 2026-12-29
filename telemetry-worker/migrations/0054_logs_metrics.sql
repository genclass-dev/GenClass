-- Structured logs and application metrics of the platform (owner request, 2026-12-05). What an app's SDKs report
-- (GenClass's own, a Sentry SDK's log and metric items, an OpenTelemetry exporter's logs and metrics), as
-- src/platform/model.ts cut it down. Six tables:
--
--   logs            one row per log line kept (src/platform/logs.ts recordLogs is the only writer)
--   log_quota       lines kept and dropped per app and day: the daily quota's counter (logs.ts)
--   metric_points   one row per metric series and hour, added up at ingest; never one row per point (metrics.ts)
--   metric_buckets  how many points of a distribution fell in each logarithmic bucket, per series and hour (metrics.ts)
--   metric_series   the series an app was allowed per day: the daily series cap's list (metrics.ts)
--   metric_usage    metric points offered and bucket rows added per app and day: what the series cap dropped, and
--                   the daily bucket quota's counter (metrics.ts)
--
-- Retention: log lines are deleted by logs.ts sweepLogs once their time is more than the kept days back (7 by
-- default), metric rows by metrics.ts sweepMetrics (30 days by default). forgetLogs and forgetMetrics delete all of
-- an app's rows when the app is deleted. Nothing here holds an address, a header, a user or a request body: only
-- what model.ts kept of a record.

-- logs: one log line. A line's place in the time order is (ts, seq): seq is unique per app, so two lines of the same
-- millisecond still have an order and a cursor "ts:seq" names exactly one line.
CREATE TABLE IF NOT EXISTS logs (
  token       TEXT NOT NULL,    -- the app's project key
  ts          INTEGER NOT NULL, -- epoch ms of the line, as model.ts kept it (whole milliseconds)
  seq         INTEGER NOT NULL, -- breaks ties inside a millisecond: the receiving day's number times 10^9 plus the line's place among the lines the app was allowed that day
  level       TEXT NOT NULL,    -- fatal | error | warning | info | debug | trace
  body        TEXT NOT NULL,    -- the line's text, scrubbed and cut to 1,000 characters by model.ts
  attrs       TEXT,             -- the line's attributes as a JSON object (at most 16 short values); NULL without
  trace_id    TEXT,             -- 32 hex characters: the trace the line was written in; NULL without
  span_id     TEXT,             -- 16 hex characters: the span the line was written in; NULL without
  service     TEXT,             -- the service of the request that brought it; NULL without
  release     TEXT,             -- the release of the request that brought it; NULL without
  environment TEXT,             -- the environment of the request that brought it; NULL without
  PRIMARY KEY (token, ts, seq)
) WITHOUT ROWID;

-- The lines of one trace, newest first. Only lines with a trace are in it.
CREATE INDEX IF NOT EXISTS logs_by_trace ON logs (token, trace_id, ts, seq) WHERE trace_id IS NOT NULL;

-- log_quota: the daily quota's counter. One upsert per request moves `used` up to at most the quota (a tenth more for
-- fatal and error lines) and adds what did not fit to `dropped`; `granted` is what that request was given, read by the
-- same request's inserts (one transaction). Kept as long as the app still has lines that old, and at least the kept days plus one.
CREATE TABLE IF NOT EXISTS log_quota (
  token   TEXT NOT NULL,    -- the app's project key
  day     TEXT NOT NULL,    -- YYYY-MM-DD (UTC) of the collector's clock when the lines arrived
  used    INTEGER NOT NULL, -- lines kept that day
  dropped INTEGER NOT NULL, -- lines that arrived past the quota that day
  granted INTEGER NOT NULL, -- lines the latest request was allowed: its fatal and error lines first, then the others
  PRIMARY KEY (token, day)
) WITHOUT ROWID;

-- metric_points: one series in one hour. Points of a series that fall in the same hour add up here, also when
-- requests arrive at the same time: count and sum add, min and max take the smaller and larger, last is the value
-- of the point with the latest time (not the one that arrived last).
CREATE TABLE IF NOT EXISTS metric_points (
  token   TEXT NOT NULL,    -- the app's project key
  name    TEXT NOT NULL,    -- the metric's name (letters, digits, _ . : / -)
  hour    INTEGER NOT NULL, -- whole hours since 1970-01-01 UTC of the points' own time
  tags    TEXT NOT NULL,    -- the series' tags as canonical JSON: an object with its keys sorted, '{}' without tags
  type    TEXT NOT NULL,    -- counter | gauge | distribution: the type of the first point of the hour
  unit    TEXT NOT NULL,    -- the unit the first point that had one named ('' without)
  count   INTEGER NOT NULL, -- points
  sum     REAL NOT NULL,    -- their values added (held within the largest finite double)
  min     REAL NOT NULL,    -- the smallest value
  max     REAL NOT NULL,    -- the largest value
  last    REAL NOT NULL,    -- the value of the point with the latest time; of two with the same time, the later to arrive
  last_ts INTEGER NOT NULL, -- epoch ms of that point, a fraction of a millisecond kept as the SDK sent it
  PRIMARY KEY (token, name, hour, tags)
) WITHOUT ROWID;

-- An app's points by hour: listMetrics and the sweep.
CREATE INDEX IF NOT EXISTS metric_points_by_hour ON metric_points (token, hour);

-- metric_buckets: a distribution's points by value, per series and hour, so that percentiles can be read. The scale
-- is in metrics.ts (metricBucketOf): 8 buckets per doubling of the value's size, negative values mirrored, bucket 0
-- for zero; bucket order is value order. A bucket that exists always adds; a new one is added only within the app's
-- daily bucket quota (metric_usage.buckets), so points spread over many sizes cannot make a row each.
CREATE TABLE IF NOT EXISTS metric_buckets (
  token  TEXT NOT NULL,    -- the app's project key
  name   TEXT NOT NULL,    -- the metric's name
  hour   INTEGER NOT NULL, -- whole hours since 1970-01-01 UTC
  tags   TEXT NOT NULL,    -- as metric_points.tags
  bucket INTEGER NOT NULL, -- the bucket's number on the scale
  count  INTEGER NOT NULL, -- points that fell in it
  PRIMARY KEY (token, name, hour, tags, bucket)
) WITHOUT ROWID;

-- metric_series: the series (a name and its tags) an app was allowed on a day of the collector's clock, at most the cap
-- (500 by default). Most of the cap is places that are held: a series that has one is let in again on each of the next
-- 7 days, whatever else arrives first; the rest of the cap is for the day's newcomers.
CREATE TABLE IF NOT EXISTS metric_series (
  token  TEXT NOT NULL,    -- the app's project key
  day    TEXT NOT NULL,    -- YYYY-MM-DD (UTC) of the collector's clock
  name   TEXT NOT NULL,    -- the metric's name
  tags   TEXT NOT NULL,    -- as metric_points.tags
  points INTEGER NOT NULL, -- points of the series kept that day
  held   INTEGER NOT NULL, -- 1: a place is held for the series for the next 7 days; 0: a newcomer of that day only
  PRIMARY KEY (token, day, name, tags)
) WITHOUT ROWID;

-- metric_usage: points offered and bucket rows added per app and day. What the series cap dropped that day is offered
-- less the sum of metric_series.points. One update per batch of buckets moves `buckets` up to at most the bucket
-- quota; `granted` is how many new bucket rows that batch was given, read by the insert that follows it (one
-- transaction).
CREATE TABLE IF NOT EXISTS metric_usage (
  token   TEXT NOT NULL,              -- the app's project key
  day     TEXT NOT NULL,              -- YYYY-MM-DD (UTC) of the collector's clock
  offered INTEGER NOT NULL,           -- valid points that arrived that day
  buckets INTEGER NOT NULL DEFAULT 0, -- new metric_buckets rows added that day: the daily bucket quota's counter
  granted INTEGER NOT NULL DEFAULT 0, -- new bucket rows the latest batch of buckets was allowed: its first `granted` are added
  PRIMARY KEY (token, day)
) WITHOUT ROWID;
