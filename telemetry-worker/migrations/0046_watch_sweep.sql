-- The sweep of recordings past their 30 days (src/watch.ts recordingSweep) reads the oldest rows of every app every 20
-- minutes: this index answers it without reading the whole table. The sweep works without it, only slower.
-- Numbered 0046: 0045 is taken by another branch (confirming an address before a report is sent to it).
CREATE INDEX IF NOT EXISTS watch_recordings_oldest ON watch_recordings (last_at);
