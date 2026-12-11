-- Cyber Safe (src/cyber.ts): the last check (JSON) and when it ran, so the tab opens at once.
ALTER TABLE cyber_stacks ADD COLUMN report TEXT;
ALTER TABLE cyber_stacks ADD COLUMN report_at TEXT;
