-- Whose visit a recording of genclass.dev's own dashboard is (src/self.ts, src/watch.ts "whose visit").
--
-- genclass.dev's signed-in pages run GenClass and record into GenClass's own app (SELF_TOKEN). The recorder sends
-- without cookies, so a recording carries no account. The page itself tells the collector which recording is the
-- signed-in account's (POST /api/account/self-watch, the session cookie): one row here, the first account to say so.
-- Read by genclass.dev's admin page (how much each account uses the dashboard); never by a customer's dashboard.
-- Deleted with the recording (after RECORDING_DAYS, or when it is deleted) and with the account, whose own
-- recordings go with it.
CREATE TABLE IF NOT EXISTS watch_accounts (
  token TEXT NOT NULL,
  rec TEXT NOT NULL,
  account_id TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (token, rec)
);
CREATE INDEX IF NOT EXISTS watch_accounts_account ON watch_accounts (account_id, at);
