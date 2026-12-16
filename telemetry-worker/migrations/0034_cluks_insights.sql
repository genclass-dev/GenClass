-- Cluks's suggestions from recordings (src/cluks-insights.ts): the last run per project.
CREATE TABLE IF NOT EXISTS cluks_insights (
  token TEXT PRIMARY KEY,
  made TEXT NOT NULL,
  visits INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL
);
