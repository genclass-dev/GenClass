-- The heatmap of Live Watch and recordings (src/watch-heat.ts, docs/runtime/LIVE-WATCH.md sections 10 and 11).
--
-- watch_vitals: the paint timings of one page view of a recording (the recorder's "T" events): the first and the
-- largest contentful paint in ms, the wait for the page's first byte, the largest paint's element as a tag and a short
-- name from its markup, an image's address without its query, and the largest paint's time in parts. `view` 0 is the
-- page load; 1 and up are page changes inside the app, where the browser measures them. Written at ingest, only for a
-- recording that has a row; deleted with the recording and after RECORDING_DAYS.
CREATE TABLE IF NOT EXISTS watch_vitals (
  token TEXT NOT NULL,
  rec TEXT NOT NULL,
  load INTEGER NOT NULL,
  view INTEGER NOT NULL,
  at TEXT NOT NULL,
  route TEXT NOT NULL,
  device TEXT,
  fcp INTEGER,
  lcp INTEGER,
  ttfb INTEGER,
  lcp_tag TEXT,
  lcp_key TEXT,
  lcp_url TEXT,
  lcp_size INTEGER,
  lcp_delay INTEGER,
  lcp_load INTEGER,
  lcp_render INTEGER,
  nav TEXT,
  PRIMARY KEY (token, rec, load, view)
);
CREATE INDEX IF NOT EXISTS watch_vitals_recent ON watch_vitals (token, at);

-- watch_stories: a recording as a story (src/watch-story.ts: its pages, what the visitor did as sentences, where each
-- click landed), made from the recording's chunks the first time something reads it and kept until the recording
-- changes (`last_at` is the recording's when the story was made). Nothing in it that the chunks do not hold; deleted
-- with the recording and after RECORDING_DAYS.
CREATE TABLE IF NOT EXISTS watch_stories (
  token TEXT NOT NULL,
  rec TEXT NOT NULL,
  last_at TEXT NOT NULL,
  made TEXT NOT NULL,
  story TEXT NOT NULL,
  PRIMARY KEY (token, rec)
);
