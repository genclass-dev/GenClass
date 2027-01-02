-- Traces of the platform (src/platform/traces.ts; owner request, 2026-12-05): the spans an app's SDKs report (GenClass's
-- own, a Sentry SDK's transactions, an OpenTelemetry exporter's), as src/platform/model.ts cut them down, grouped by
-- trace. Written by recordSpans only, which costs one row here per trace touched and one part row per trace and
-- request, never one row per span. Four tables:
--
--   traces        one row per trace: what the list shows, added up from every part whatever order they arrive in
--   trace_parts   the spans themselves, as JSON: at most one part per trace and request
--   trace_links   which trace has a span that links to which other trace, so a trace finds the ones that link to it
--   trace_hours   how many new traces an app had kept and not kept in each hour: the hourly budget's counter
--
-- Limits (traces.ts): 1,000 spans and 64 parts per trace, 200,000 bytes of JSON per part, 50 traces per request,
-- 3,000 new traces per app and hour by default. Spans past a limit are not stored and are counted in traces.dropped
-- (a new trace that is not kept gets no row and counts in trace_hours.dropped).
-- Rows are deleted by sweepTraces (traces.ts) once a trace started more than the kept days ago, and all of an app's
-- by forgetTraces when the app is deleted.

-- traces: one row per trace. Upserted: started is the smallest and ended the largest seen, the counts add up, the
-- root is the best one seen (root_rank, then the earliest).
CREATE TABLE IF NOT EXISTS traces (
  token     TEXT NOT NULL,              -- the app's project key
  trace_id  TEXT NOT NULL,              -- 32 hex characters
  started   INTEGER NOT NULL,           -- epoch ms: the earliest start of a span of a stored part (a part cut at 1,000 spans counts whole)
  ended     INTEGER NOT NULL,           -- epoch ms: the latest end of a span of a stored part (likewise)
  ms        INTEGER NOT NULL,           -- ended - started
  name      TEXT,                       -- the root span's name; NULL when no part had a root
  kind      TEXT,                       -- the root span's kind: server | client | internal | producer | consumer | browser
  op        TEXT,                       -- the root span's operation class: http, db, pageload...
  root_ms   INTEGER,                    -- the root span's duration
  root_rank INTEGER NOT NULL DEFAULT 0, -- 0 no root yet; 1 a span whose parent was not in its request; 2 a span with no parent
  root_at   INTEGER,                    -- epoch ms the root span started: of two roots of one rank the earlier is kept
  route     TEXT,                       -- the root's route, else the earliest server or page span's of the first part that had one
  services  TEXT NOT NULL DEFAULT '[]', -- JSON array of the service names seen, sorted, at most 8
  spans     INTEGER NOT NULL DEFAULT 0, -- spans stored
  errors    INTEGER NOT NULL DEFAULT 0, -- stored spans whose status is error
  parts     INTEGER NOT NULL DEFAULT 0, -- parts stored (at most 64)
  seen      INTEGER NOT NULL DEFAULT 0, -- requests that carried spans of it; 1 marks a row made by the current request
  took      INTEGER NOT NULL DEFAULT 0, -- spans stored from the latest request: its part insert, in the same transaction, reads it
  dropped   INTEGER NOT NULL DEFAULT 0, -- spans not stored because a limit was reached
  flags     INTEGER NOT NULL DEFAULT 0, -- bits: 1 a root took 1,000 ms or more; 2 spans were dropped; 4 a span links to another trace
  received  INTEGER NOT NULL,           -- epoch ms the collector received its first part
  PRIMARY KEY (token, trace_id)
) WITHOUT ROWID;
-- the list, newest first
CREATE INDEX IF NOT EXISTS traces_recent ON traces (token, started);
-- the list of traces with an error, however many others lie between them
CREATE INDEX IF NOT EXISTS traces_errors ON traces (token, started) WHERE errors > 0;

-- trace_parts: the spans one request carried for one trace. A row can be 200 KB, so this table keeps its rowid (a
-- WITHOUT ROWID table stores whole rows in its key's tree, which suits small rows only); the primary key is still how
-- it is read.
CREATE TABLE IF NOT EXISTS trace_parts (
  token       TEXT NOT NULL,            -- the app's project key
  trace_id    TEXT NOT NULL,            -- the trace the spans belong to
  part        INTEGER NOT NULL,         -- 1 and up, in the order the collector stored them
  n           INTEGER NOT NULL,         -- spans in this part
  service     TEXT,                     -- the request's service name: a span without its own is this one's
  release     TEXT,                     -- the request's release name
  environment TEXT,                     -- the request's environment name
  at          INTEGER NOT NULL,         -- epoch ms the collector received it
  spans       TEXT NOT NULL,            -- JSON array of spans in short keys (traces.ts StoredSpan), at most 200,000 bytes
  PRIMARY KEY (token, trace_id, part)
);

-- trace_links: one row per pair of traces where a span of the first links to a span of the second (a browser
-- request's span links the server span that answered it). The link itself is in the span; this is the way back.
CREATE TABLE IF NOT EXISTS trace_links (
  token      TEXT NOT NULL,             -- the app's project key
  from_trace TEXT NOT NULL,             -- the trace that holds the linking span
  to_trace   TEXT NOT NULL,             -- the trace the link names
  at         INTEGER NOT NULL,          -- epoch ms the collector received the linking span
  PRIMARY KEY (token, from_trace, to_trace)
) WITHOUT ROWID;
-- from a trace to the traces that link to it
CREATE INDEX IF NOT EXISTS trace_links_to ON trace_links (token, to_trace);

-- trace_hours: the hourly budget's counter. Kept while the app has traces received in that hour (sweepTraces finds an
-- app's old traces through its old hours, so the table of traces needs no index on time alone).
CREATE TABLE IF NOT EXISTS trace_hours (
  token   TEXT NOT NULL,                -- the app's project key
  hour    TEXT NOT NULL,                -- the UTC hour of the collector's clock: YYYY-MM-DDTHH
  kept    INTEGER NOT NULL DEFAULT 0,   -- new traces kept in this hour: what the budget is counted against
  dropped INTEGER NOT NULL DEFAULT 0,   -- new traces not kept: over the budget, outside the kept share, or past 50 in one request
  PRIMARY KEY (token, hour)
) WITHOUT ROWID;
-- the sweep: hours older than the kept days, of every app
CREATE INDEX IF NOT EXISTS trace_hours_hour ON trace_hours (hour);
