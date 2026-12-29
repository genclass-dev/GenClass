-- The platform's alert engine (src/platform/alerts.ts; owner request, 2026-12-05): what it last told an app's owner,
-- so that an alert is not sent again within its quiet period and a recovery closes the alert it answers. Written and
-- read by src/platform/alerts.ts and by nothing else. Nothing here comes from a request: a rule's id, the subject the
-- stores named (an issue's id, a job's or an uptime check's name, a release's name as model.ts kept it) and times.
--
-- How long rows are kept (alerts.ts alertRetention, the daily cron): an issue rule's row 2 days after its last alert
-- (its quiet period is an hour), a job's or an uptime check's row 30 days after its last change, any row 90 days, and
-- every row of an app that no longer exists at the next daily run (forgetAlerts deletes them with the app at once).
CREATE TABLE IF NOT EXISTS platform_alerts (
  token   TEXT NOT NULL,              -- the app's project key
  rule    TEXT NOT NULL,              -- issue.new | issue.regressed | issue.spike | job | uptime | perf.regression
  subject TEXT NOT NULL,              -- the issue's id, the job's or the uptime check's name, the release's name
  state   TEXT NOT NULL,              -- issues and releases: 'sent'; a job or an uptime check: the state last told (failing | missed | down | ok)
  sent    TEXT NOT NULL,              -- ISO time of the last alert (a job's or an uptime check's: of its last change)
  via     INTEGER NOT NULL DEFAULT 0, -- where that alert went: 1 the app's forwarding destinations, 2 e-mail (a recovery goes where it went)
  tries   INTEGER NOT NULL DEFAULT 0, -- a job's or an uptime check's alert that arrived nowhere: how often it was sent again (alerts.ts resendAlerts)
  told    TEXT,                       -- a job's or an uptime check's: the rule of the alert ("job.timed-out"), for sending it again
  PRIMARY KEY (token, rule, subject)
) WITHOUT ROWID;
-- the daily retention
CREATE INDEX IF NOT EXISTS platform_alerts_sent ON platform_alerts (sent);
-- the minute cron's read of the alerts about a job or an uptime check that arrived nowhere (resendAlerts)
CREATE INDEX IF NOT EXISTS platform_alerts_unsent ON platform_alerts (sent) WHERE via = 0 AND state NOT IN ('sent', 'ok');
