-- Event codes (src/event-codes.ts): one code per hackathon or meetup, redeemed by many people, each of whom gets a plan
-- for some days with no card and no subscription.
--   event_codes        the codes GenClass made (scripts/event-codes.mjs writes the INSERTs). `max_uses` and `closes`
--                      bound what one code can cost; `off` = 1 stops it at once.
--   event_redemptions  who used which code: once per account and code. `ends` is when that person's plan ends.
-- accounts.comp_own_limits: the comp_until of a grant that has its plan's own limits (apps, seats, recordings), where a
-- grant GenClass gives by hand has none. It counts only while it equals comp_until, so a later grant by hand, which
-- moves comp_until, is an ordinary one again with nothing to reset.
CREATE TABLE IF NOT EXISTS event_codes (
  code     TEXT PRIMARY KEY,
  event    TEXT NOT NULL,
  plan     TEXT NOT NULL DEFAULT 'team',
  days     INTEGER NOT NULL DEFAULT 90,
  opens    TEXT,
  closes   TEXT NOT NULL,
  max_uses INTEGER NOT NULL,
  created  TEXT NOT NULL,
  off      INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS event_redemptions (
  code       TEXT NOT NULL,
  account_id TEXT NOT NULL,
  redeemed   TEXT NOT NULL,
  ends       TEXT NOT NULL,
  PRIMARY KEY (code, account_id)
);
CREATE INDEX IF NOT EXISTS event_redemptions_account ON event_redemptions (account_id);
ALTER TABLE accounts ADD COLUMN comp_own_limits TEXT;
