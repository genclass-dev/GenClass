# Security policy

GenClass finds and fixes what breaks in web apps. This policy covers all of it: the GenClass app at
[genclass.dev](https://genclass.dev) (the website, accounts, the dashboard, the page check and Cyber Safe), the
`genclass` command, the tools for coding agents (the MCP server and the GitHub App), and the open-source runtime
library that runs inside your web app. We take reports about any of it seriously.

## Reporting a vulnerability

Please report security issues privately, not in public GitHub issues, discussions or pull requests.

- **Email:** [mehar@genclass.dev](mailto:mehar@genclass.dev)
- **GitHub:** a private vulnerability report on the GenClass repository
  ([Security → Report a vulnerability](https://github.com/genclass-dev/GenClass/security/advisories/new)).

Include what you can of:

- **for genclass.dev:** the page or API address, the account you tested with (never its password), the steps or the
  request that shows the problem, and the impact you see;
- **for a package:** the package and version (`GenClass.runtime.status`, or the version in `package.json`), how
  GenClass was installed (`@genclass/runtime/auto`, `GenClass.init`, the script tag), the mode (`observe`, `guard`,
  `heal`), a minimal page or steps that reproduce it, and the impact you see.

What to expect:

| | target |
|---|---|
| acknowledgement | within 3 business days |
| first assessment (severity, what is affected) | within 10 business days |
| fix or mitigation for high and critical issues | as soon as possible, normally within 30 days; fixes to genclass.dev go live for everyone, with nothing to upgrade |
| disclosure | coordinated with you; we credit reporters who want to be credited |

There is no bug bounty programme at this time: a report does not entitle you to payment, and asking for money in return
for a report or for keeping it private is not good faith under this policy.

## Testing GenClass in good faith

We want you to look for weaknesses in GenClass. If you make a good-faith effort to follow this policy, we will consider
your research authorized, we will work with you to understand and fix the issue quickly, and GenClass, Inc. will not
recommend or pursue legal action related to your research. If a third party starts legal action against you for
research that followed this policy, we will make this authorization known. Research that follows this policy is not
abuse under our [terms](https://genclass.dev/terms), and we will not suspend your account for it.

Good faith means:

- **Use your own accounts and data.** Test with accounts, apps and GitHub repositories you created for testing, and use
  a second account of your own to show that one account can reach another's. Never change, move or delete anything that
  is not yours, and never use a token, session or dashboard link that is not yours, even one you found in public: tell
  us where you found it. If you reach anyone else's data (another account's apps, reports, recordings, dashboard links,
  email address or payment details), stop, do not keep, copy or share it, and tell us right away.
- **Stop at proof.** Use a weakness only as far as you need to show that it exists, and look at no more data than that.
  Do not use it to keep access, install anything or reach other systems. To show that the page check or Cyber Safe can
  reach an address it should not, point it at a server you control and stop there.
- **Test GenClass, not other people's websites.** This policy authorizes testing only of what is listed under
  [In scope](#in-scope), not of anything else GenClass runs. When you test the page check, Cyber Safe or the `genclass`
  command, point them at genclass.dev or at sites you own or have the owner's permission to test, never at anyone
  else's. A website that installs the GenClass runtime belongs to its owner, not to us.
- **Do not degrade the service.** No denial of service, load testing or high-volume automated scanning, and do not run
  the page check, Cyber Safe, sign-up or our emails in bulk: each run costs us money and uses limits other people rely
  on. Keep automated tools slow enough that other people's use of genclass.dev is not affected.
- **Stay within these limits:** no social engineering of our team or our customers, no physical testing, no sending
  email or messages to other people through our forms, and no testing of the services we use (Cloudflare, Stripe,
  Google, GitHub, OpenAI): report problems in those to them.
- **Give us time.** Keep the details private for 90 days after your report. If we release a fix within those 90 days,
  keep them private until 30 days after the fix, so people can upgrade. We can agree on a different date with you.

If you are not sure whether something is allowed, ask first at [mehar@genclass.dev](mailto:mehar@genclass.dev).

## In scope

### The GenClass app (genclass.dev)

- the website and docs at genclass.dev, and genclass.ai and genclass.tech, which redirect there;
- sign-up and sign-in (email and password, Google, GitHub, passkeys and the passkey step), sessions, the device flow
  behind `genclass login`, account pages, apps, team and plan pages, and the private dashboard link;
- the dashboard: reports, events, visitor analytics, recordings and heatmaps, and anything one account can see or change
  of another's;
- the page check (genclass.dev/scan) and Cyber Safe (genclass.dev/cyber-safe): for example a way to make them reach an
  internal or private address, or to read a report someone else ran;
- the same services at their workers.dev addresses: genclass-scan.mehar-144.workers.dev (the hosted page check, which
  the `scan` command and the MCP server's `genclass_scan` call) and genclass-telemetry.mehar-144.workers.dev (the
  collector; runtime 0.2.1 and earlier send there);
- the API under genclass.dev/api and the collector that receives telemetry (`telemetry-worker/`), including anything
  that sends more than [TELEMETRY.md](packages/runtime/TELEMETRY.md) says;
- the plan and billing pages on genclass.dev (Stripe's own checkout pages are Stripe's) and the emails we send.

### The `genclass` command and the tools for coding agents

- the `genclass` command (npm `genclass`, `packages/cli`) and the runtime's own commands (`packages/runtime/bin`:
  `init`, `remove`, `login`, `connect`, `whoami`, `logout`, `dashboard`, `scan` (alias `audit`), `fetch-model`, `info`),
  including the session credentials `login` stores in `~/.config/genclass/credentials.json`
  (`$XDG_CONFIG_HOME/genclass/` when that is set to an absolute path; `%APPDATA%\genclass\` on Windows; on macOS and
  Linux, file mode 600 in a directory with mode 700), and the app token and private dashboard link `init` saves in
  `.genclass.local` in the project (it makes sure git ignores that file, adding it to `.gitignore` when needed; the link
  is a secret: whoever holds it sees the app's dashboard);
- the MCP server (`@genclass/mcp`), including a way for a web page or another user on the machine to reach its local
  bridge on 127.0.0.1;
- the GitHub App, genclass-dev[bot] (`telemetry-worker/src/github`): a way to make it act on a webhook GitHub did not
  sign, comment or open an issue where it is not installed, run a command for someone without the access the guide
  names, read a private repository without a plan, link a repository to an app whose owner did not ask for it, turn
  text from an uploaded race file into markup, a link or a mention, or keep or expose a token
  ([docs/github-app/DESIGN.md](docs/github-app/DESIGN.md), "Threats");
- the integrations: `@genclass/playwright`, and `@genclass/sv`, `@genclass/nuxt` and `@genclass/astro` (in this
  repository, not yet released on npm).

### The runtime library

The runtime runs inside your web app: it wraps the page's network and timer APIs, reads application state and, when you
opt in, changes how requests, responses and state writes proceed.

- the runtime (`packages/runtime/src`), its zero-code entries (`/auto`, the script-tag build) and the devtools overlay;
- the model loader and host (integrity checks, Cache Storage, the worker) and the model package
  `@genclass/runtime-model`;
- the telemetry client, including anything it sends beyond what [TELEMETRY.md](packages/runtime/TELEMETRY.md) says;
- a way to make GenClass act where its documentation says it never does (see
  [INTERCEPTION.md](packages/runtime/INTERCEPTION.md), "What it never does"): for example changing a request's body,
  retrying a non-idempotent request without an idempotency key, acting on a `requests.protect` endpoint, acting in
  `observe` mode, or writing discovered React or Zustand state.

### Out of scope

- anything not listed under In scope, even if GenClass runs it (other hostnames, our team's own tools and machines): it
  is not covered by the authorization above; ask us first at [mehar@genclass.dev](mailto:mehar@genclass.dev) if you
  think it should be;
- other people's websites, including sites that install the GenClass runtime: report a problem there to the site's
  owner, and if GenClass causes it, tell us how to reproduce it without testing their site;
- the services we use (Cloudflare, Stripe, Google, GitHub, OpenAI) and denial of service against infrastructure we do
  not operate;
- scanner output with no shown impact: missing security headers, version numbers, cookie flags, email records (SPF,
  DMARC) or clickjacking on a page with no sensitive action;
- the model choosing a wrong action within what the documentation allows (that is a quality issue: please open a normal
  issue with the situation from `rt.explain(id)`), and attacks that need script execution in the page (any page script
  already has the same access GenClass has; see the threat model).

## Supported versions

genclass.dev is always the current version: we fix it in place, so there is nothing to upgrade. For the published
packages, security fixes go into the newest release (and, for the runtime, the newest `0.2.x` release); upgrade to
receive them.

| package | supported |
|---|---|
| `genclass` (the `genclass` command), the newest release | yes |
| `@genclass/mcp`, `@genclass/playwright`, the newest release of each | yes |
| `@genclass/sv`, `@genclass/nuxt`, `@genclass/astro` (not yet released on npm) | the code on `main` |
| `@genclass/runtime`, the newest published release (npm dist-tag `latest`, the 1.0 line since 2026-12-27) | yes |
| `@genclass/runtime`, the newest published `0.2.x` release (`0.2.3`) | yes |
| `@genclass/runtime`, the `0.3.0` prereleases (`0.3.0-beta.0` to `beta.11`) | no: upgrade to the newest release |
| `@genclass/runtime`, all `0.1.0` betas and alphas | no |
| `genclass-runtime` (the former short name for the CLI, deprecated in this repository but not yet marked with `npm deprecate`; newest on npm 0.1.0-beta.3, which installs `@genclass/runtime` 0.1.0-beta.3 without a warning) | no: use `@genclass/runtime` |
| `@genclass/runtime-model`, the version the supported runtime loads by default (`DEFAULT_MODEL_BASE_URL`) | yes |
| older releases of any package, and `research/` and the other directories of this repository that are not published packages | no |

## Security design

- [telemetry-worker/src/auth.ts](telemetry-worker/src/auth.ts), its opening comment: how genclass.dev protects
  sign-in, passkeys, sessions and the tokens of the `genclass` command.
- [docs/runtime/THREAT-MODEL.md](docs/runtime/THREAT-MODEL.md): who could attack an app through GenClass, how, the
  mitigations in the code and the risks that remain.
- [packages/runtime/INTERCEPTION.md](packages/runtime/INTERCEPTION.md): every API GenClass wraps or listens to, what
  each mode may change, the preconditions and undo of every action, and how `disable()` and `?genclass=off` restore
  the page. A unit test keeps it in sync with the code.
- [packages/runtime/TELEMETRY.md](packages/runtime/TELEMETRY.md) and [PRIVACY.md](PRIVACY.md): what leaves the page.
- [docs/runtime/SCANNING.md](docs/runtime/SCANNING.md): what Cyber Safe, `scan` and `genclass suggest` send to a site,
  their limits, the government exclusion, what an active assessment needs, and who is responsible for what.
- [docs/github-app/DESIGN.md](docs/github-app/DESIGN.md): the GitHub App's permissions (no repository contents), how
  it treats uploaded race files as untrusted, and what stops each threat it was built against.
- [Verifying a published tarball](#verifying-a-published-tarball) (below): how to check that a published tarball was
  built from this repository.
- Advisories: [docs/security/](docs/security/). Latest: [2026-10, a link could raise the mode](docs/security/2026-10-mode-raise.md),
  fixed in `0.3.0-beta.2` and `0.2.3`; the four further findings from the review of that fix (route look-alikes,
  an invalid `mode`, a stale sample bucket, aggressiveness level names) are fixed in `0.2.3` (npm's `latest` from
  2026-10-28 to 0.3.0) and `0.3.0-beta.5` (`beta`, 2026-11-03).

Recommended for production: keep the default `observe` mode until you have looked at what GenClass reports for your
app; set `mode` explicitly (a URL parameter can then only lower it); keep payment, checkout and sign-in endpoints
observe-only with `requests: { protect: protectPreset("payments", "auth") }`; if your app uses the text model, self-host it and
onnxruntime-web behind a Content-Security-Policy (README, "Content-Security-Policy and self-hosting"); review `rt.audit()`.

## Verifying a published tarball

Anyone can check a published version against this repository. For a version published by the release workflow
(`.github/workflows/release.yml`, from a `v*` tag, with npm provenance):

```sh
# 1. registry signatures and the provenance attestation (in any project that installed it)
npm install @genclass/runtime@<version>
npm audit signatures                    # counts packages with verified registry signatures and verified attestations
npm view @genclass/runtime@<version> dist.attestations   # the provenance bundle URL
# npmjs.com shows "Built and signed on GitHub Actions" with links to the workflow run, the commit and release.yml
```

The provenance names the repository, the workflow file, the tag and the commit SHA the tarball was built from. To
compare the contents with that commit yourself (any published version, also the hand-published ones):

```sh
V=<version>
mkdir -p /tmp/gc-verify && cd /tmp/gc-verify
npm pack @genclass/runtime@$V                       # the published tarball, byte for byte
npm view @genclass/runtime@$V dist.shasum dist.integrity gitHead
shasum -a 1 genclass-runtime-$V.tgz                 # equals dist.shasum
mkdir published && tar -xzf genclass-runtime-$V.tgz -C published
git clone https://github.com/genclass-dev/GenClass.git src && cd src
git checkout v$V                                    # or the commit in the provenance / gitHead
ONNXRUNTIME_NODE_INSTALL=skip npm ci --no-audit --no-fund
npm run build -w @genclass/runtime
cd packages/runtime && npm pack && mkdir ../../../rebuilt && tar -xzf genclass-runtime-$V.tgz -C ../../../rebuilt
cd /tmp/gc-verify && diff -r published/package rebuilt/package && echo "same files, same contents"
```
