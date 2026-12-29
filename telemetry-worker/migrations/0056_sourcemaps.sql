-- Source maps an app uploaded, so a minified frame of an error can be shown as the place in the app's own source
-- (src/platform/sourcemaps.ts writes and reads it). One row per map; the map itself is in R2, gzip-compressed, under
-- sourcemaps/<token>/<id>.json.gz. A map is found by its debug id, else by the release and the file's name, else by
-- the file's name when one map has it. An upload of the same debug id, or of the same release and file name, replaces
-- the map that had it (of the same release and file name only when one of the two has no debug id: two debug ids are
-- two files). At most 2,000 maps and 2 GiB per app: an upload past that removes the maps used longest ago. A
-- map not used and not uploaded for 90 days is deleted by the daily sweep (sweepSourceMaps), and all of an app's with
-- the app (forgetSourceMaps).
CREATE TABLE IF NOT EXISTS sourcemaps (
  token     TEXT NOT NULL,     -- the app's project key
  id        TEXT NOT NULL,     -- 32 hex characters: a SHA-256 of the token, debug id, release, file and the map's bytes (the same upload gives the same id)
  debug_id  TEXT,              -- the map's debug id as 32 hex characters (lower case, no dashes); NULL when it has none
  file      TEXT,              -- the generated file the map belongs to, as a frame's file is kept (src/sentry.ts filePath); NULL when only a debug id is known
  base      TEXT,              -- the last part of file ("index-4f3a2b1c.js"): what a frame's file is looked up by
  release   TEXT,              -- the release it was built for, as a batch names it (src/platform/model.ts cleanName); NULL when none was given
  size      INTEGER NOT NULL,  -- bytes stored in R2 (compressed): what the app's 2 GiB counts
  raw       INTEGER NOT NULL,  -- bytes of the map's JSON once decompressed: what reading it costs
  uploaded  TEXT NOT NULL,     -- ISO time of the upload (the same upload again moves it)
  last_used TEXT NOT NULL,     -- ISO time a frame was last looked up in it, moved at most once a day; the upload's time until then
  PRIMARY KEY (token, id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS sourcemaps_debug ON sourcemaps (token, debug_id);
CREATE INDEX IF NOT EXISTS sourcemaps_base ON sourcemaps (token, base, release);
CREATE INDEX IF NOT EXISTS sourcemaps_token_used ON sourcemaps (token, last_used);
CREATE INDEX IF NOT EXISTS sourcemaps_used ON sourcemaps (last_used);
