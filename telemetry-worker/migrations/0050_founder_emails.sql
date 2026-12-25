-- The first emails a new account gets are from Karan, a person, not from "GenClass" (src/founder.ts; owner request,
-- 2026-12-25).
--
-- accounts.first_name: the first name Google gives with a sign-in (the `given_name` claim of its checked id_token; the
--   sign-in already asks for the `profile` scope), for "Hey Alex,". NULL for every other account: a name is never
--   guessed from an address. Written when an account that gets these emails is made or linked to Google, so not while
--   they are off. Deleted with the account.
-- founder_emails: one row per account and step, so each email goes out at most once.
--   kind 'welcome' | 'stuck' | 'live' | 'story': claimed before the email is sent; ok = 1 once it was accepted.
--   kind 'reply': the account's mailbox wrote back to karan@genclass.dev. 'stop': it asked for no more of these.
--   Either one ends the emails. No text of any email, in or out, is kept.
-- Additive only; until it is applied nothing is sent and no name is kept. Apply before the deploy:
--   npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote
ALTER TABLE accounts ADD COLUMN first_name TEXT;

CREATE TABLE IF NOT EXISTS founder_emails (
  account_id TEXT NOT NULL,
  kind       TEXT NOT NULL,
  at         TEXT NOT NULL,
  ok         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, kind)
) WITHOUT ROWID;
