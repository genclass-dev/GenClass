-- Live Watch and recordings (src/watch.ts, docs/runtime/LIVE-WATCH.md section 5): one row per recording (a tab's
-- visit), written when its first chunk arrives (only while the app's plan has recordings left this UTC month) and
-- updated about once a minute from the summary the runtime sends with its chunks. The chunks themselves are in R2
-- under watch/<token>/<rec>/; rows and chunks go after RECORDING_DAYS (the daily sweep and the bucket's lifecycle rule).
-- country and city are Cloudflare's for the request (request.cf); the IP address is never stored.
CREATE TABLE IF NOT EXISTS watch_recordings (
  token TEXT NOT NULL,
  rec TEXT NOT NULL,
  month TEXT NOT NULL,
  started TEXT NOT NULL,
  last_at TEXT NOT NULL,
  device TEXT,
  w INTEGER,
  h INTEGER,
  country TEXT,
  city TEXT,
  entry TEXT,
  dur_ms INTEGER NOT NULL DEFAULT 0,
  pages INTEGER NOT NULL DEFAULT 1,
  clicks INTEGER NOT NULL DEFAULT 0,
  flags INTEGER NOT NULL DEFAULT 0,
  chunks INTEGER NOT NULL DEFAULT 1,
  ended INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (token, rec)
);
CREATE INDEX IF NOT EXISTS watch_recordings_recent ON watch_recordings (token, last_at);
CREATE INDEX IF NOT EXISTS watch_recordings_month ON watch_recordings (token, month);
