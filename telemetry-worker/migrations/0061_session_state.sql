-- How each Sentry session was counted, by its id, so its later records move it once (src/platform/releases.ts
-- "Sessions with an id"; PRIVACY.md "Errors, traces, logs and monitoring"). The id is the Sentry SDK's random session
-- id, never a user's; at most 20,000 new ones per app and UTC day (SESSION_IDS_DAY); a row goes SESSION_STATE_DAYS (3)
-- days after the session's first record, or with its app.
CREATE TABLE IF NOT EXISTS session_state (
  token   TEXT NOT NULL,    -- the app's project key
  sid     TEXT NOT NULL,    -- the session's id: 32 hex characters
  release TEXT NOT NULL,    -- the release it is counted under, or '(none)'
  day     TEXT NOT NULL,    -- the UTC day (days since 1970) it is counted on
  status  TEXT NOT NULL,    -- the outcome it is counted as: ok, errored, abnormal or crashed
  at      INTEGER NOT NULL, -- epoch ms the collector first counted it
  PRIMARY KEY (token, sid)
);

CREATE INDEX IF NOT EXISTS session_state_at ON session_state (at);
