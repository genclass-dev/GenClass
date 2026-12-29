-- The picture Google gives an account that signs in with Google (owner, 2026-12-06: genclass.dev's header shows the
-- signed-in account's picture). The `picture` claim of Google's checked id_token (the sign-in already asks for the
-- `profile` scope), kept only when it is an https address on googleusercontent.com; written at every Google sign-in,
-- sign-up and Link, so a changed picture follows at the next one. NULL for every other account and until then.
-- Read by genclass.dev's site worker (read-only, its /avatar), which fetches the picture and serves it from
-- genclass.dev, so a visitor's browser never asks Google. Deleted with the account.
ALTER TABLE accounts ADD COLUMN google_picture TEXT;
