-- Page speed and route latency (src/platform/perf.ts, which is the only writer): how long pages take to show and to
-- answer (the Web Vitals a browser measured, with what was behind each one), how long server routes and the browser's
-- requests take, and the same numbers per release so that two releases can be compared. Nothing here is one
-- visitor's: every row is a count for a day. What is counted is what src/platform/model.ts kept of a record (a route
-- with its ids taken out, a short selector, a file's path without its host): no text of a page, no address, no user.
--
-- Rows are kept as long as the app's daily counters (perf.ts sweepPerf, called by the daily sweep with the plan's
-- days) and are deleted with the app (perf.ts forgetPerf). perf_keys, the per-app cap's list, is kept for today and
-- yesterday only.

-- perf_hist: one histogram bucket of one key on one day. A request adds to the buckets its samples fall in
-- (count = count + excluded.count), so requests at the same time add up. The scale a bucket number stands for is in
-- perf.ts (bucketBounds): a logarithmic one for milliseconds (about 9% wide, with the Web Vitals thresholds as
-- edges), a linear one in steps of 0.005 for CLS.
CREATE TABLE IF NOT EXISTS perf_hist (
  token   TEXT NOT NULL,              -- the app's project key
  scope   TEXT NOT NULL,              -- vital | server | browser
  release TEXT NOT NULL,              -- '' counts every release together; a release's name is that release's own copy; '(older)' holds releases past the 20 newest
  day     TEXT NOT NULL,              -- YYYY-MM-DD (UTC), the day the collector received the samples
  key     TEXT NOT NULL,              -- vital: route TAB name TAB device ('' when not known); server: service TAB "METHOD route"; browser: "METHOD route"
  bucket  INTEGER NOT NULL,           -- the bucket's number on the key's scale
  count   INTEGER NOT NULL,           -- samples that fell in the bucket
  errors  INTEGER NOT NULL DEFAULT 0, -- of those, requests that failed (server and browser; 0 for a vital)
  PRIMARY KEY (token, scope, release, day, key, bucket)
) WITHOUT ROWID;

-- perf_causes: what was behind a page-speed measurement, counted per route, measurement, device and day. At most 40
-- of these rows are written per request.
CREATE TABLE IF NOT EXISTS perf_causes (
  token  TEXT NOT NULL,    -- the app's project key
  route  TEXT NOT NULL,    -- the page's route
  day    TEXT NOT NULL,    -- YYYY-MM-DD (UTC), the day the collector received it
  name   TEXT NOT NULL,    -- the measurement: LCP, INP, CLS, ...
  device TEXT NOT NULL,    -- mobile | tablet | desktop, '' when not known
  kind   TEXT NOT NULL,    -- target (the element) | script (a script that held the page up) | file (the LCP resource) | part (one part of the measurement's time)
  cause  TEXT NOT NULL,    -- target: the short selector; script: file TAB function; file: the file's path; part: the part's name (renderDelay, inputDelay, ...)
  count  INTEGER NOT NULL, -- measurements that named it
  total  REAL NOT NULL,    -- script and part: its milliseconds, summed; target and file: the measurement's value, summed
  PRIMARY KEY (token, route, day, name, device, kind, cause)
) WITHOUT ROWID;

-- perf_releases: the release names an app sent with a page-speed measurement or a timed request, and when. The 20
-- with the latest first_seen are the releases perf_hist keeps by name; a name stays here after that so that a late
-- sample of an old release is not taken for a new release. At most 50 new names per app and UTC day are added (a
-- sample of a release past that counts under '(older)'); names not seen for the kept days are deleted, and past the
-- 200 seen most recently per app, those that are not one of its 20 newest.
CREATE TABLE IF NOT EXISTS perf_releases (
  token      TEXT NOT NULL, -- the app's project key
  release    TEXT NOT NULL, -- the release's name as model.ts kept it
  first_seen TEXT NOT NULL, -- ISO time the collector first received a sample of it: the order of releases
  last_seen  TEXT NOT NULL, -- ISO time of the latest sample
  PRIMARY KEY (token, release)
) WITHOUT ROWID;

-- The newest releases of an app by first sample, read by every write that carries a release (the 20 kept by name)
-- and by the count of names first seen today (at most 50 new ones a day): a walk of a few index entries, never a sort
-- of every name the app ever sent.
CREATE INDEX IF NOT EXISTS perf_releases_first ON perf_releases (token, first_seen, release);

-- perf_keys: the per-app cap's list. What one app may add per UTC day of the collector's clock: a histogram key (once
-- for all releases, release '', and once for the release copy it was written under) or a cause. What is on the
-- day's list is always counted; a new entry joins while the day's list is shorter than the cap (perf.ts KEYS_MAX, 10,000, by
-- default), decided in the statement that writes the list. A histogram cell or a cause is written only when its entry
-- is on the list. Holds the same names as perf_hist and perf_causes and nothing else.
CREATE TABLE IF NOT EXISTS perf_keys (
  token   TEXT NOT NULL,    -- the app's project key
  day     TEXT NOT NULL,    -- YYYY-MM-DD (UTC), the day the collector received the samples
  scope   TEXT NOT NULL,    -- vital | server | browser (a perf_hist key) | cause (a perf_causes row)
  release TEXT NOT NULL,    -- as perf_hist.release; '' for a cause
  key     TEXT NOT NULL,    -- the perf_hist key; for a cause: route TAB name TAB device TAB kind TAB cause
  n       INTEGER NOT NULL, -- samples (a cause: measurements) of the call that put it on the list
  PRIMARY KEY (token, day, scope, release, key)
) WITHOUT ROWID;
