-- Shared clips (src/share.ts, docs/runtime/LIVE-WATCH.md section 15): a piece of a recording its app's owner made a
-- public link for. The clip itself, with everything the owner chose not to show already taken out, is in R2 under
-- share/<id>/; this row says whose it is, what the page says, and when the link ends.
--
-- rec, before_rec: the recordings the clips were made from. A link goes when either of them does.
-- page:            what the public page shows besides the clips, as JSON (src/share.ts SharePage).
-- views:           how often the clip was opened. A count and nothing else: no address, no browser, no time.
--
-- Additive only. Apply before deploying the worker that serves /s/<id>:
--   npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote

CREATE TABLE IF NOT EXISTS shares (
  id         TEXT PRIMARY KEY,
  token      TEXT NOT NULL,
  project_id TEXT NOT NULL,
  rec        TEXT NOT NULL,
  before_rec TEXT,
  title      TEXT NOT NULL,
  page       TEXT NOT NULL,
  created    TEXT NOT NULL,
  expires    TEXT NOT NULL,
  views      INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS shares_token ON shares (token, created);
CREATE INDEX IF NOT EXISTS shares_expires ON shares (expires);
