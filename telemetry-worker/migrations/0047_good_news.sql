-- Good news next to the problems (src/wins.ts, src/milestones.ts; the owner's request, 2026-12-23): what went well on an
-- app, from its own visits. Only for apps that turned visitor analytics on.
--
-- visits.source:  where the visit came from, as the runtime already sends it when a visit opens: the utm_source value
--                 (one with a dot only when it is a site GenClass knows: it may be an e-mail address), else the referring
--                 host, else "(direct)"; "(automated)" for a crawler or a script. NULL: a visit from before this migration, or one whose first
--                 batch never arrived.
-- visits.country: the visit's two-letter country (request.cf), already counted per visit since 0010. NULL: unknown.
-- visits.again:   1 when the browser had been here before, 0 when it had not, NULL when it could not tell.
-- Never a name, an e-mail address, an IP address or a city, and nothing that links one visit to another. The rows still
-- go after 90 days.
--
-- projects.wins:  the pages that mean something good happened, as the app's owner confirmed them, as JSON:
--                 { "pages": [{ "kind": "purchase" | "signup" | "form" | "key", "step": route, "name"? }], "no": [route] }
--                 ("no": guesses the owner turned down, never asked again).
--
-- milestones:     the firsts and round numbers an app reached (rule "purchase:1", "visits:100", "source:ChatGPT"), once for
--                 good, so each is told at most once. `sent` is when an email told the owner, or "-" when none ever will
--                 (reached before GenClass looked). Rules that start with "seen:" say which counts were looked at before.
--
-- Additive only. Apply before deploying the worker that writes these columns: without them nothing is counted of a batch
-- that carries a visit, its problems included.
--   npx --yes wrangler@4 d1 migrations apply genclass-dashboard --remote

ALTER TABLE visits ADD COLUMN source TEXT;
ALTER TABLE visits ADD COLUMN country TEXT;
ALTER TABLE visits ADD COLUMN again INTEGER;
ALTER TABLE projects ADD COLUMN wins TEXT;

CREATE TABLE IF NOT EXISTS milestones (
  project_id TEXT NOT NULL,
  rule       TEXT NOT NULL,
  at         TEXT NOT NULL,
  sent       TEXT,
  PRIMARY KEY (project_id, rule)
) WITHOUT ROWID;
