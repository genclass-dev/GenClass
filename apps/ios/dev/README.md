# Dev helpers for the phone apps

Small scripts for working on `apps/ios` and `apps/android`. None of them is part of an app, and none of them talks to
genclass.dev: the two that make requests refuse any address but this machine's.

| file | what it does |
|---|---|
| `seed.mjs` | Fills a local collector with a test account, two apps (Acme Store, Acme Docs), their numbers and three finished visits; `--live <minutes>` keeps two visitors on the site; `--approve <code>` approves the app's sign-in code as the test account. An app gets its numbers once; `--again` adds another set. |
| `ask-stub.mjs` | Sits in front of the local collector and answers `POST /api/cli/ask` with a fixed text in the server's own shape, so Cluks's chat can be looked at without a model key. Everything else passes through unchanged. Its answers say they are a stand-in. |
| `kinds.mjs` | Writes `GenClass/Resources/kinds.json` and the Android app's `app/src/main/assets/kinds.json` (what each kind of problem is called, means and how it is fixed) from `packages/cli/src/kinds.mjs`, the genclass command's table that a test keeps equal to the dashboard. `--check` says whether both copies are current. |
| `icon.swift` | Draws the 1024 px app icon from the logo's points (`telemetry-worker/src/mark.ts`): `swift apps/ios/dev/icon.swift <out.png>`. |

## The test account

`seed.mjs` signs up `ada@example.com` on the local collector with the password the worker's own tests use
(`telemetry-worker/test/account-helpers.ts`). It exists only in the local database (`wrangler dev`'s `.wrangler` or a
`--persist-to` folder). It is never a real person's account and never reaches genclass.dev.

## The test fixtures

`GenClassTests/Fixtures/sample-7d.json` and `sample-24h.json` are answers from genclass.dev's public sample dashboard
(simulated data, no account): `GET https://genclass.dev/api/projects/sample?range=7d` and `?range=24h`. The tests read
fixed numbers from them, so refresh them only together with those numbers in `GenClassTests/ModelTests.swift`.
