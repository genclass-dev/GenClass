-- What `npx @genclass/runtime init` reports once it has put GenClass in an app (src/installs.ts, POST /v1/installed):
-- one row per app, so Get started and the dashboard can say "installed, now publish it" while they wait for the
-- first visit (a page on localhost sends nothing). Nothing about the app's pages or code: the framework init found,
-- the runtime version and the mode. The row goes with its app (deleteProject, and the daily sweep for any left over).
-- Additive only; until it is applied the route writes nothing and the pages read no install.
-- Apply before deploying the worker that reads it:
--   npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote

CREATE TABLE IF NOT EXISTS installs (
  token     TEXT PRIMARY KEY,   -- the app's own key (projects.token)
  at        TEXT NOT NULL,      -- ISO time of the newest report
  first_at  TEXT NOT NULL,      -- ISO time of the first
  framework TEXT,               -- what init found ("Vite + React", "Next.js", "plain HTML"), at most 40 characters
  runtime   TEXT,               -- the runtime version init installed
  mode      TEXT,               -- observe, guard or heal
  n         INTEGER NOT NULL DEFAULT 1
);
