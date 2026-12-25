-- Discord as a forwarding destination (src/forward.ts). The table's CHECK names the kinds it takes, and SQLite cannot
-- change a CHECK in place, so the table is made again with the new list and every row is copied into it as it is. D1
-- runs the file as one transaction: either all of it happens or none of it does.
--
-- Apply before deploying the worker that offers Discord; the worker before it keeps working on the new table:
--   npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote

CREATE TABLE integrations_0049 (
  project_id TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('sentry', 'posthog', 'datadog', 'slack', 'discord', 'webhook')),
  config     TEXT NOT NULL,
  enabled    INTEGER NOT NULL DEFAULT 1,
  created    TEXT NOT NULL,
  last_sent  TEXT,
  last_error TEXT,
  PRIMARY KEY (project_id, kind)
) WITHOUT ROWID;
INSERT INTO integrations_0049 (project_id, kind, config, enabled, created, last_sent, last_error)
  SELECT project_id, kind, config, enabled, created, last_sent, last_error FROM integrations;
DROP TABLE integrations;
ALTER TABLE integrations_0049 RENAME TO integrations;
