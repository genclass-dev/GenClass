# @genclass/mcp

### Your coding agent can see the race, replay it, and prove the fix.

An MCP server for Claude Code and other coding agents. It connects to the pages of your app running on your machine
(through [`@genclass/runtime`](https://www.npmjs.com/package/@genclass/runtime)'s agent link) and gives the agent:

- **What happened, in order.** Every click, request and response, the order the responses were delivered, what each
  response wrote into the app's state, and uncaught errors with the click and request that led to them.
- **Bugs that never throw.** A response that overwrote newer data (the classic stale search result or lost edit), the
  same order submitted twice by two clicks, and the on-device model's own detections.
- **Races found before users find them.** `genclass_explore` runs your steps again with the network answering in
  different orders (and slower, if you like) and reports what ends differently from the run where responses came back
  in order.
- **Proof.** `genclass_replay` delivers the exact order that produced a bug again, before your fix (reproduced) and
  after it (not reproduced), and `genclass_explain` writes a Playwright test that fails while the bug is there.

By default everything stays on your machine (see Privacy). No dependencies. The server is free. For developers who want the loop run for
them, GenClass runs it as a service under Enterprise: the MCP server, collector and dashboard hosted by GenClass or
inside your network ([genclass.dev/enterprise](https://genclass.dev/enterprise)).

## Install

Pick your client. Every block pins this release, so the client starts exactly this version;
`npx -y @genclass/mcp@0.2.8 config <client>` prints the same lines, and `genclass_setup` prints the block for the
client it runs in.

<!-- install:start (generated from src/clients.ts by `npm run sync -w @genclass/mcp`; edit it there) -->

### Claude Code

As a plugin (the server, a prompt hook that brings new findings to each prompt, and the `genclass` skill with the procedure):

```
/plugin marketplace add genclass-dev/genclass-plugin
/plugin install genclass@genclass
```

Or the server alone (`--scope project` writes `.mcp.json` for everyone on the project; `--scope user` for all your projects). `init` also writes the skill to `.claude/skills/genclass/SKILL.md` (`--no-skill` leaves it out):

```bash
claude mcp add --scope project genclass -- npx -y @genclass/mcp@0.2.8
# or: npx -y @genclass/mcp@0.2.8 init --hook   (.mcp.json and the skill, plus the prompt hook in .claude/settings.json)
```

Or just the skill (no server): `npx skills add genclass-dev/genclass-plugin`. (`genclass-dev/genclass-plugin` is this plugin at a repository root, assembled from this package; the marketplace in `genclass-dev/GenClass` lists the same plugin.)

### Claude Desktop

Settings, Developer, Edit Config (`~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows):

```json
{
  "mcpServers": {
    "genclass": {
      "command": "npx",
      "args": [
        "-y",
        "@genclass/mcp@0.2.8"
      ]
    }
  }
}
```

### Cursor (Grok Build desktop app)

[![Add genclass MCP server to Cursor](https://cursor.com/deeplink/mcp-install-dark.png)](https://cursor.com/install-mcp?name=genclass&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBnZW5jbGFzcy9tY3BAMC4yLjgiXX0%3D) or `cursor://anysphere.cursor-deeplink/mcp/install?name=genclass&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBnZW5jbGFzcy9tY3BAMC4yLjgiXX0%3D`

Or `.cursor/mcp.json` in the project (`~/.cursor/mcp.json` for all projects):

```json
{
  "mcpServers": {
    "genclass": {
      "command": "npx",
      "args": [
        "-y",
        "@genclass/mcp@0.2.8"
      ]
    }
  }
}
```

### Grok Build CLI

The terminal agent, `grok` (`--scope project` writes `.grok/config.toml` in the project, for everyone on it):

```bash
grok mcp add genclass -- npx -y @genclass/mcp@0.2.8
grok mcp doctor genclass   # checks that it starts and connects
```

Or `~/.grok/config.toml` (`.grok/config.toml` in the project). The first start downloads the package; if that takes longer than the default 30 seconds, add `startup_timeout_sec`:

```toml
[mcp_servers.genclass]
command = "npx"
args = ["-y", "@genclass/mcp@0.2.8"]
```

`grok` also reads the project's `.mcp.json` and `.cursor/mcp.json`, so a project already set up for Claude Code or Cursor needs nothing more. If a project's server does not show up, `grok inspect` lists the servers it loaded and where each came from; its docs say that trusting the folder (`/hooks-trust`, or `grok --trust`) covers a project's servers too. Grok Build's desktop app takes the Cursor block.

### VS Code

[![Install in VS Code](https://img.shields.io/badge/VS_Code-VS_Code?style=flat-square&label=Install%20Server&color=0098FF)](https://vscode.dev/redirect/mcp/install?name=genclass&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40genclass%2Fmcp%400.2.8%22%5D%7D) or from a terminal:

```bash
code --add-mcp '{"name":"genclass","command":"npx","args":["-y","@genclass/mcp@0.2.8"]}'
```

Or `.mcp.json` at the workspace root (the portable format; `.vscode/mcp.json` takes the same entry under `servers`):

```json
{
  "mcpServers": {
    "genclass": {
      "command": "npx",
      "args": [
        "-y",
        "@genclass/mcp@0.2.8"
      ]
    }
  }
}
```

### Codex CLI

As a plugin (the server and the `genclass` skill):

```bash
codex plugin marketplace add genclass-dev/genclass-plugin
codex plugin add genclass@genclass
```

Or the server alone:

```bash
codex mcp add genclass -- npx -y @genclass/mcp@0.2.8
```

Or `~/.codex/config.toml` (`.codex/config.toml` in a trusted project). The first start downloads the package, so allow more than the default 10 seconds:

```toml
[mcp_servers.genclass]
command = "npx"
args = ["-y", "@genclass/mcp@0.2.8"]
startup_timeout_sec = 30
```

### Gemini CLI

As an extension (the server and the `genclass` skill):

```bash
gemini extensions install https://github.com/genclass-dev/genclass-plugin
```

Or the server alone:

```bash
gemini mcp add genclass npx -- -y @genclass/mcp@0.2.8   # -s user: for all projects
```

Or `.gemini/settings.json` in the project (`~/.gemini/settings.json` for all projects):

```json
{
  "mcpServers": {
    "genclass": {
      "command": "npx",
      "args": [
        "-y",
        "@genclass/mcp@0.2.8"
      ]
    }
  }
}
```

### Windsurf (Devin Desktop)

`~/.codeium/windsurf/mcp_config.json` (Windsurf), `~/.config/devin/mcp_config.json` (Devin Desktop's Cascade agent; `%APPDATA%\devin\mcp_config.json` on Windows):

```json
{
  "mcpServers": {
    "genclass": {
      "command": "npx",
      "args": [
        "-y",
        "@genclass/mcp@0.2.8"
      ]
    }
  }
}
```

Devin CLI and Devin Desktop's Devin Local agent:

```bash
devin mcp add -s user genclass -- npx -y @genclass/mcp@0.2.8
```

### Cline

```bash
cline mcp add genclass --yes -- npx -y @genclass/mcp@0.2.8
```

Or MCP Servers, Configure, Configure MCP Servers (`~/.cline/data/settings/cline_mcp_settings.json`):

```json
{
  "mcpServers": {
    "genclass": {
      "command": "npx",
      "args": [
        "-y",
        "@genclass/mcp@0.2.8"
      ]
    }
  }
}
```

### Goose

`goose://extension?cmd=npx&arg=-y&arg=%40genclass%2Fmcp%400.2.8&id=genclass&name=genclass&description=Find%20race%20conditions%20by%20reordering%20responses%2C%20replay%20one%2C%20prove%20the%20fix` (open it to install), or `goose configure` (Add Extension, Command-line Extension, command `npx -y @genclass/mcp@0.2.8`), or `~/.config/goose/config.yaml`:

```yaml
extensions:
  genclass:
    type: stdio
    name: genclass
    enabled: true
    cmd: npx
    args: ["-y", "@genclass/mcp@0.2.8"]
    env_keys: []
    envs: {}
    timeout: 300
```

### Zed

`~/.config/zed/settings.json` (`.zed/settings.json` in the project), or Settings, AI, MCP Servers, Add Server:

```json
{
  "context_servers": {
    "genclass": {
      "command": "npx",
      "args": [
        "-y",
        "@genclass/mcp@0.2.8"
      ]
    }
  }
}
```

### JetBrains IDEs

AI Assistant: Settings, Tools, AI Assistant, Model Context Protocol (MCP), Add, then this JSON. Junie: `.junie/mcp/mcp.json` in the project (`~/.junie/mcp/mcp.json` for all projects), same JSON:

```json
{
  "mcpServers": {
    "genclass": {
      "command": "npx",
      "args": [
        "-y",
        "@genclass/mcp@0.2.8"
      ]
    }
  }
}
```

### OpenCode

`opencode.json` in the project (`~/.config/opencode/opencode.json` for all projects), or `opencode mcp add`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "genclass": {
      "type": "local",
      "command": [
        "npx",
        "-y",
        "@genclass/mcp@0.2.8"
      ],
      "enabled": true
    }
  }
}
```

<!-- install:end -->

Any other MCP client: a stdio server, command `npx`, arguments `-y @genclass/mcp@0.2.8`, no environment variables
required.

### The `genclass` skill

The server's instructions (sent when it connects) tell the agent when to reach for GenClass: the symptom words
("sometimes", "randomly", "only in production", "on slow connections", a value that "flips back", stale or old
results, lost edits, double submits, sideways scrolling), the code changes that call for an explore, the scan before a
UI change is done, and the first call for each. The procedure (the explore arguments, the Playwright pairing, how to
read a report, what to say when done, what to do when the tools are missing) is the `genclass` skill,
[`plugin/skills/genclass/SKILL.md`](plugin/skills/genclass/SKILL.md). Three ways to get it:

- the plugin installs it with the server and the hook;
- `npx -y @genclass/mcp@0.2.8 init` writes it to `.claude/skills/genclass/SKILL.md` in the project (`--no-skill`
  leaves it out). The written file carries a `genclass:init` marker line: a rerun replaces a file with the marker and
  leaves one without it (yours, or edited), and says which;
- `npx skills add genclass-dev/genclass-plugin` (the skills CLI: Codex, Cursor, Copilot, Gemini CLI, Claude Code and
  others) or `gh skill install genclass-dev/genclass-plugin genclass` (GitHub CLI 2.90 or later, for Copilot) installs
  the skill alone, with no server (the skill then says how to add one). `npx skills add genclass-dev/GenClass`
  installs the same file from this repository's root copy, `skills/genclass/SKILL.md`.

To remove it: delete `.claude/skills/genclass/` (or the directory the skill tool wrote to); with the plugin,
`/plugin uninstall genclass@genclass`.

Then connect the app's development build (once). `init` does it for you: it runs the runtime CLI at the version it
pins with `init --agent-link`, which shows the lines it adds after GenClass's import in your entry file and asks
first (`--no-link` skips it, `--yes` answers yes for you). In an app that has no GenClass yet, that command sets
GenClass up for your live site too: the `/auto` import, a new app and token on genclass.dev, telemetry and Live Watch
on. It shows all of it before it asks. For development only, use `init --no-link` and add the lines below by hand. The
agent link needs `@genclass/runtime`
0.3.0-beta.1 or later: `npm install @genclass/runtime@1.0.0`, the version this release was tested with (the older
0.2.x has no agent entry). Put the lines in the file the browser loads first: `src/main.ts` or `src/main.tsx` (Vite),
`src/hooks.client.ts` (SvelteKit), `instrumentation-client.ts` (Next.js 15.3 or later):

```ts
import { GenClass } from "@genclass/runtime";
import { connectAgent } from "@genclass/runtime/agent";

// Next.js: process.env.NODE_ENV === "development"
if (import.meta.env.DEV) {
  const rt = GenClass.init();
  connectAgent(rt);
}
```

A production build drops all of this (measured with Vite, esbuild and Next.js 15; the package's `sideEffects` list names
neither entry). Load a page of the dev server and ask the agent for `genclass_status`. The agent can also ask `genclass_setup`,
which reads your `package.json` and shows the lines for your framework.

These lines record clicks, requests and errors, but not what a response wrote into your state, so `genclass_findings`
lists no `stale-write` from them alone. With the `/auto` import, which `init` writes, React, Redux and Zustand state is
found by itself; register other state with `rt.atom` or `rt.guard`. `genclass_explore` needs neither: it compares what
the page shows.

A plain HTML page has no build step, so neither `import.meta.env` nor `process.env` exists there. Use the script tag, and
load the agent entry of the same version on your machine only. Keep both out of the page you publish:

```html
<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0" data-telemetry="off"></script>
<script type="module">
  if (["localhost", "127.0.0.1"].includes(location.hostname)) {
    const { connectAgent } = await import("https://cdn.jsdelivr.net/npm/@genclass/runtime@1.0.0/dist/agent.js");
    connectAgent(GenClass.runtime);
  }
</script>
```

The skill and the server's instructions tell the agent to show you each of these and wait for your yes: running that
install or adding those lines; `npx playwright install chromium` and `npm i -D playwright`; `genclass_scan` with `hosted: true`; writing a fix or a
test when you only asked what broke.

## What the agent does with it

```
you:    the search results are sometimes for an older query; find out why and fix it
agent:  genclass_findings → f1 [stale-write] /search: the response to GET /api/search "?q=reac"
        overwrote "search.results" after a newer GET /api/search had already written it
        genclass_explain f1 → steps, delivery order, a replay, a regression test
        genclass_replay arm f1 → (loads the page, types) → result: REPRODUCED
        (fixes the handler to keep only the latest answer, adds the test)
        genclass_replay arm f1 → result: not reproduced
        genclass_explore start {slow_ms: 600} → 9 runs → report: no race
```

On a real page in headless Chromium (the package's end-to-end check), explore found that race in 5 of 6 reordered runs
of a page that never showed it on the developer's fast backend, the generated test failed on the buggy page and passed
on the fixed one, and explore on the fixed page reported nothing. Details: [docs/runtime/AGENT.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/AGENT.md).

What it calls a race is what the page shows or writes, not the noise of a running page: an age that moved by the time
the session took ("13 minutes ago", "14 minutes ago"), a field name made for each load and a different count of a POST
that only reads are not differences by themselves; "3:30 PM" against "4:00 PM" and a save that never went out are. With
`slow_ms` one load runs with no added delay (`runs + 3` loads: 2 slow baselines, that one, and the reordered runs): what
both slow baselines show and it does not is named as what a slow response alone does, and what only one of them does is
"worth a look". A report that compared nothing says `NO VERDICT`, not "no race".

## Tools

| tool | |
|---|---|
| `genclass_status` | connected pages, counts of findings, explore and replay state |
| `genclass_findings` | ranked, deduplicated findings: races, stale writes, errors, duplicate requests, model detections, visual checks |
| `genclass_explain` | one finding in causal order, the recorded steps, the replay, a Playwright regression test |
| `genclass_explore` | `start` / `report` / `stop`: find what depends on response order |
| `genclass_replay` | `arm` / `result`: reproduce one finding exactly |
| `genclass_analytics` | per-endpoint latency, error rates and request counts, learned relations and flows; production numbers from your GenClass dashboard |
| `genclass_sessions` | `{id?, live?, limit?}`: what real visitors did on the live site, from your dashboard's Recordings and Live Watch: the recorded visits newest first (device, place, first page, pages, clicks, problems), who is on the site now with `live: true`, and one visit told as a story with `id` (a visit's id, the start of one, or `latest`): each page in order, each click with the element and whether anything changed, what did not answer, the errors |
| `genclass_heatmap` | `{days?, route?, device?}`: every recorded visit added up, from your dashboard's Heatmap: for each page its loads, FCP and LCP in milliseconds at the 75th percentile with the share of good, slow and poor loads, the largest element and where the time went; where visitors click on one page (each element with its selector, clicks, clicks that changed nothing, rage clicks), how far down they scroll, and the findings with what to do about each |
| `genclass_issues` | `{status?, sort?, limit?}`: the app's errors in production, grouped into issues and ranked by impact (or the last seen, the newest, the most events): each with its id, type and message, where it is raised, whether the app caught it, events in 24 hours and 7 days, sessions, first and last seen and the release, and the counts of open, new and returning issues. Errors come from the runtime in a web page (`monitor: true`), `@genclass/node` on a Node.js server, or GenClass's Python package |
| `genclass_issue` | `{id}` (an issue's id, the start of one, or `top`): one issue in full: the stack from the frame that raised, mapped to the original file and line with the source lines around it when the app uploaded source maps; the steps before it (pages, clicks, requests with their status); the newest event's route and release; the measured checks on its trace; and where to look first, from that evidence only |
| `genclass_trace` | `{id?, route?, min_ms?, errors_only?, limit?}`: one trace as a text waterfall (each span under its parent with its start, duration and failure; the services; the measured checks with the spans they name), or without `id` the kept traces, newest first |
| `genclass_performance` | `{days?, route?, device?}`: Web Vitals per page at the 75th percentile with their rating, the change against the period before, where the time goes and the elements and scripts behind it; the slowest server routes and browser requests; and what got slower with the newest release (a measured check) |
| `genclass_setup` | the lines to add for your framework, and the config lines for the client it runs in |
| `genclass_scan` | `{url, phone?, hosted?, maxLoads?, concurrency?, delay?}`: audit a page (the dev server, your own site or one you have permission to check; never a government website: the server refuses one before it runs anything) with the measured visual checks in headless Chromium: a score and each problem with its element, selector and a suggested CSS fix, plus the JSON report. Runs `npx @genclass/runtime@1.0.0 scan --json --local` (or the project's own runtime when it is newer than 0.3.4), the address never through a shell; a site you do not run is scanned only with a runtime newer than 0.3.4, which follows its redirects without asking a government site and keeps request limits (with an older one: your dev server, or `hosted: true`); needs Playwright's Chromium (`npx playwright install chromium`), or `hosted: true` for the genclass.dev page check (public pages only, the URL is sent there); the agent asks before either. `maxLoads` (1 to 20), `concurrency` (1 to 4) and `delay` (seconds, 0 to 60) are passed as the runtime's `--max-loads`, `--concurrency` and `--delay` only when given, and need a runtime with those flags (newer than 0.3.4) |
| `genclass_clear` | forget recorded runs and findings |

## New findings without asking

- **Channels** (Claude Code research preview): start Claude Code with
  `claude --dangerously-load-development-channels server:genclass` and new findings arrive in the session as they
  happen (`notifications/claude/channel`).
- **Prompt hook** (part of the Claude Code plugin): `npx -y @genclass/mcp@0.2.8 init --hook` adds a `UserPromptSubmit`
  hook to `.claude/settings.json`; each prompt then carries the findings that changed since the last one.

## Environment

| variable | default | |
|---|---|---|
| `GENCLASS_AGENT_PORT` | `47357` | the bridge's port (the page then needs `connectAgent(rt, { url })`) |
| `GENCLASS_STATE_DIR` | `.genclass/agent` | where findings persist between sessions; `none` keeps them in memory |
| `GENCLASS_DASHBOARD` | | your dashboard's private link, for `genclass_analytics` `production`, `genclass_sessions`, `genclass_heatmap`, `genclass_issues`, `genclass_issue`, `genclass_trace` and `genclass_performance` (`sample` reads the public sample, which has no recorded visits, errors, traces or page speed) |
| `GENCLASS_REPORT` | | `on` (with `GENCLASS_DASHBOARD`), or a dashboard link or secret: mirror this server's log of the loop to that dashboard's Closed-loop development view (each finding, each time its evidence is read, each replay armed and its verdict, each regression test written, each explore report, each clear), which draws every issue's path (found, reproduced, fix proven, closed, or round again) with counts and lists the log. Ids, kinds, page paths, verdicts, counts and times only, never page text; off unless set ([AGENT.md section 4.5](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/AGENT.md)) |
| `GENCLASS_AGENT_ORIGINS` | | exact page origins allowed besides this machine's, e.g. `http://192.168.1.20:5173` (the page then needs `connectAgent(rt, { anyHost: true })`) |
| `GENCLASS_TOKEN_DIR` | `~/.genclass` | where the bridge keeps its API token (mode 0600) for the hook and other sessions |

## Security

The bridge listens on 127.0.0.1 only and checks the `Host` header. Pages may talk to it only from your machine
(`localhost`, `127.0.0.1`, `*.localhost`) or an origin you list in `GENCLASS_AGENT_ORIGINS` (a `*.test` or LAN dev host): a public
website, a router page or a captive portal you visit cannot plant findings, and a page can only add to its own run.
The agent API refuses browsers and needs a token only your user can read. Everything a page sends is validated,
capped, stripped of invisible characters and shown to the agent as quoted data, never as instructions. Nothing leaves
your machine (the exceptions are under Privacy). See section 6 of
[AGENT.md](https://github.com/genclass-dev/GenClass/blob/main/docs/runtime/AGENT.md).

## Privacy

By default the server collects nothing and sends nothing to GenClass or anyone else. Findings stay on your machine, in
`.genclass/agent/` in the server's working directory (the project, for clients that start servers there; set
`GENCLASS_STATE_DIR` for clients that do not, such as Claude Desktop), which the server gitignores, and in the bridge's memory; the bridge's token is in
`~/.genclass`. `genclass_analytics` `{source: "production"}`, `genclass_sessions` and `genclass_heatmap` read
your own GenClass dashboard when you set `GENCLASS_DASHBOARD` to its private link: they ask that dashboard and send it
nothing else. What they bring back is what the dashboard shows you under your app's plan (recorded visits as text:
page paths, element names and labels, timings; never a password, a card number or what a visitor typed, which the
recorder does not keep). `genclass_issues`, `genclass_issue`, `genclass_trace` and `genclass_performance` read the
same dashboard's errors, traces and page speed the same way, read-only: what GenClass kept of what your app's SDK sent
(scrubbed on a best effort before it was stored), and the original source lines around a stack's frames when you
uploaded source maps. `genclass_scan` loads the page the
agent names (that is the page's own traffic) in a local browser; only with `hosted: true` is the URL sent to the
genclass.dev page check, and when the project has no `@genclass/runtime` with `scan`, npx downloads the version this release pins, `@genclass/runtime@1.0.0`, from npm. The address is handed to Node as one argument, never to a shell or to npx, and one with a control character in it is refused. With `GENCLASS_REPORT` set (off by
default) the server also mirrors its log of the loop to that dashboard, in small batches: the id, kind and page path of
each finding, when its evidence was read, each replay armed and its verdict, when a regression test was written, each
explore report (page loads compared, races found) and each clear, so the dashboard's Closed-loop development view
draws every issue's path (found, reproduced, fix proven, closed, or round again) and lists what the agent did; never a
title, an evidence line, a snapshot or any page text, and nothing it sends feeds a decision.

The lines above start the runtime in development builds only. On a local or private address it sends no diagnostics (it
does fetch its on-device model from jsDelivr). Running it in production is a separate choice this server does not need:
outside the check `GenClass.init()` runs for every visitor and sends its disclosed anonymous diagnostics from public
hosts by default ([PRIVACY.md](https://github.com/genclass-dev/GenClass/blob/main/PRIVACY.md)), which
`GenClass.init({ telemetry: false })` turns off; the agent link is not part of them.

## License

Apache-2.0
