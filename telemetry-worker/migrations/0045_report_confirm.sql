-- GenClass writes to an address only once its mailbox has said yes (src/report-confirm.ts). Until this migration a
-- typed address (an email and password sign-up, or a password added to a GitHub account) got reports, alerts and setup
-- reminders without anybody there having asked for them. Now it gets one email, "confirm your address", and nothing
-- else until the link in it is confirmed. An address Google vouched for (accounts.email_verified = 1) goes on as before.
--
-- These columns decide only what is emailed. Signing in, linking Google or GitHub and email_verified never read them:
-- a stranger's account whose address somebody confirmed is still that stranger's account and nobody else's.
--
-- accounts.report_address: the address (lower case) whose mailbox confirmed this account's email; it counts only while
--   it equals lower(accounts.email), so another address starts unconfirmed.
-- accounts.report_asked: ISO time of the last "confirm your address" email. NULL: none yet. An account from before this
--   migration has NULL and gets that email at its next slot, in place of the report. '': it could not be sent (a limit,
--   or a failure) and is not tried again by itself; the button on the account page still sends it.
-- accounts.report_stopped: ISO time the mailbox stopped the emails (an unsubscribe, or "This wasn't me"). Only a
--   confirmation from an email sent after it starts them again; a signed-in session cannot.
-- accounts.report_mailbox, unsubscribes.mailbox: mailboxHash of the row's email (SHA-256; src/report-confirm.ts), so
--   rows of one mailbox are found whatever way each writes it (a +tag, Gmail's dots). NULL: not worked out yet; the
--   hourly run fills it, and a reader works it out from the address until then. A migration that changes what counts as
--   one mailbox sets both to NULL again.
-- Additive only; until it is applied the worker sends what it sent before.
-- Apply before deploying the worker that reads it:
--   npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote

ALTER TABLE accounts ADD COLUMN report_address TEXT;
ALTER TABLE accounts ADD COLUMN report_asked TEXT;
ALTER TABLE accounts ADD COLUMN report_stopped TEXT;
ALTER TABLE accounts ADD COLUMN report_mailbox TEXT;
CREATE INDEX IF NOT EXISTS accounts_report_mailbox ON accounts (report_mailbox);
-- An address on genclass.dev/unsubscribe (migration 0024) is not sent the question either.
ALTER TABLE unsubscribes ADD COLUMN mailbox TEXT;
CREATE INDEX IF NOT EXISTS unsubscribes_mailbox ON unsubscribes (mailbox);

-- "Confirm your address" emails per UTC day, under three keys: 'a:<account id>', 'm:<hash of the mailbox>' and, for a
-- domain that is not a large public mail provider's, 'h:<hash of the domain>' (confirmed ones are taken off that count).
-- So many accounts cannot fill one mailbox, nor one domain whose every address is the same mailbox. Kept 31 days (the
-- mailbox's and the domain's limits are over 30).
CREATE TABLE IF NOT EXISTS report_confirm_sends (
  key TEXT NOT NULL,
  day TEXT NOT NULL,
  n   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key, day)
) WITHOUT ROWID;

-- Mailboxes that answered "This wasn't me": no account may email them again. Only a SHA-256 hash of the mailbox (the one
-- in the link they pressed it on, so it works when the account is gone), never the address. A deleted row is a mailbox that could be written to again, so nothing deletes them.
CREATE TABLE IF NOT EXISTS report_blocks (
  hash    TEXT PRIMARY KEY,
  created TEXT NOT NULL
) WITHOUT ROWID;
