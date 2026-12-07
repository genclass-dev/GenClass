-- Cyber Safe (src/cyber.ts): the stack a project's owner gave, as they gave it (package names, versions, product lines).
CREATE TABLE IF NOT EXISTS cyber_stacks (
  project_id TEXT PRIMARY KEY,
  stack TEXT NOT NULL,
  updated TEXT NOT NULL
);
