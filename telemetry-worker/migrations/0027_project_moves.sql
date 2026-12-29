-- Moving a project to another account (src/move.ts; the owner's request, 2026-11-30): the owner names the other
-- account by its ID, GenClass emails that account a link, and the project moves when that account, signed in, accepts.
-- One request per project; it goes when accepted, declined or cancelled, and after 7 days (the daily sweep).
-- `hash` is the SHA-256 hex of the code in the emailed link; the code itself is never stored.
CREATE TABLE IF NOT EXISTS project_moves (
  hash          TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL UNIQUE,   -- projects.id
  from_account  TEXT NOT NULL,          -- the owner who asked (accounts.id)
  to_account    TEXT NOT NULL,          -- the account it goes to (accounts.id)
  created       TEXT NOT NULL,
  expires       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS project_moves_to ON project_moves (to_account);
CREATE INDEX IF NOT EXISTS project_moves_expires ON project_moves (expires);
