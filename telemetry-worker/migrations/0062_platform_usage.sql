-- What each app used of the platform today (src/platform/usage.ts): the counters behind the limits that must hold for
-- an app as a whole, whatever address its records come from. A project key is public (it is on the app's pages), so a
-- limit per address alone does not bound what one app can make the database hold or write. No text of a record is here:
-- a day and five numbers. One row per app and day, so counting a request is one row written; it goes USAGE_DAYS (3)
-- days after its day, or with its app.
CREATE TABLE IF NOT EXISTS platform_usage (
  token       TEXT NOT NULL,              -- the app's project key
  day         TEXT NOT NULL,              -- the UTC day of the collector's clock: YYYY-MM-DD
  writes      INTEGER NOT NULL DEFAULT 0, -- rows the day's records were estimated to write
  bytes       INTEGER NOT NULL DEFAULT 0, -- bytes they were estimated to take in the database
  level       INTEGER NOT NULL DEFAULT 0, -- how far past its budget the app was before its last request (0: not)
  session_ids INTEGER NOT NULL DEFAULT 0, -- session ids whose outcome was kept (session_state)
  releases    INTEGER NOT NULL DEFAULT 0, -- release names seen for the first time
  PRIMARY KEY (token, day)
) WITHOUT ROWID;

-- When the minute run last worked (src/platform/monitors.ts noteSweep), so that jobs expected while GenClass itself was
-- away are not told as missed. One row; nothing of any app.
CREATE TABLE IF NOT EXISTS platform_marks (
  name TEXT NOT NULL PRIMARY KEY, -- 'sweep'
  at   INTEGER NOT NULL           -- epoch milliseconds
) WITHOUT ROWID;
