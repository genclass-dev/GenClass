-- Where a new account came from (src/source.ts; owner, 2026-12-08), so genclass.dev's admin page can count, per link
-- or linking site, how many people signed up, connected an app and were still sending data 14 days later.
--   source       a tag from the address of the page the person arrived on (?src=<tag>, or the standard utm_source):
--                lower case, 1 to 40 of a-z 0-9 . _ -; or "cli" for a sign-up the genclass command started with no tag.
--   source_host  the host name of the site that linked to genclass.dev (no path, no query), lower case.
-- Both are written once, when the account row is made, and never changed. NULL for every account made before this
-- migration, for a sign-up that carried neither, and for a browser that sends Global Privacy Control (Sec-GPC: 1).
-- Read by genclass.dev's admin page only (the site worker, read-only); never shown to the account or to other users,
-- never sent to a third party. Deleted with the account.
-- Numbered 0041: 0033 to 0040 are taken by feat/platform-parity (pull request #348), as 0023 is by feat/partner-api.
ALTER TABLE accounts ADD COLUMN source TEXT;
ALTER TABLE accounts ADD COLUMN source_host TEXT;
