# Installing the GenClass MCP server (for coding agents)

This page adds the GenClass MCP server, a tool for the coding agent itself. It doesn't add GenClass to a web app or its live
site. If that is what the user asked for, run `npx genclass status --json` in the app's folder instead, then
`npx genclass setup --yes` ([the guide for agents](packages/cli/README.md#for-coding-agents)).

These are the steps for an agent (Cline or another) that is asked to install the MCP server. It runs on the user's machine and is
`@genclass/mcp` on npm: it records what happens inside the pages of the user's web app running on this machine,
re-runs a page with network responses delivered in different orders to find race conditions, replays one exact order,
and writes a Playwright regression test; it also audits any page for visual bugs (`genclass_scan`). It is free, it
needs no API key and no account, and it sends nothing off the machine (unless the agent asks `genclass_scan` for
`hosted: true`, which sends that URL to the genclass.dev page check, or you set `GENCLASS_DASHBOARD` or `GENCLASS_REPORT`, which talk to your own dashboard). (Closed-loop development as a service, with the MCP server, collector and dashboard run for a customer's
developers by GenClass or inside their network, is an Enterprise offer: https://genclass.dev/enterprise.)

## 1. Requirements

- Node.js 20 or later (`node --version`).
- A web app the user runs with a local dev server (Vite, Next.js, webpack and others).

## 2. Add the server to the MCP settings

Add this entry to the client's MCP settings, merging it with the servers already there. Claude Code: `.mcp.json` in the
project. Cursor: `.cursor/mcp.json` in the project. Cline: MCP Servers, Configure MCP Servers,
`cline_mcp_settings.json`. For others, `npx -y @genclass/mcp@0.2.8 config <client>` prints the lines:

```json
{
  "mcpServers": {
    "genclass": {
      "command": "npx",
      "args": ["-y", "@genclass/mcp@0.2.8"]
    }
  }
}
```

Keep the version pinned as shown, then reload the client's MCP servers (or restart the client) so it starts this one. No
environment variables are required. Optional ones: `GENCLASS_AGENT_PORT` (the
bridge's port, default 47357), `GENCLASS_STATE_DIR` (default `.genclass/agent` in the server's working directory, which is
the project when the client starts servers there; `none` keeps findings in memory).

## 3. Connect the app's development build

The page side is `@genclass/runtime` 0.3.0-beta.1 or later, which has the agent link (`@genclass/runtime/agent`). Call
the `genclass_setup` tool (it reads `package.json` in the server's working directory; if that is not the project,
use the lines below) and it prints the exact lines for the framework. Show the user those lines and wait for a yes
before you run or add them. In general (the version this release of the server was tested with):

```bash
npm install @genclass/runtime@1.0.0
```

In the app's browser entry, development builds only. Vite: `src/main.ts` or `src/main.tsx`. SvelteKit:
`src/hooks.client.ts` (create it if the app has none). Next.js 15.3 or later: `instrumentation-client.ts` in the
project's root, or in `src/` when the app is there; before 15.3, a client component loaded once from the root layout:

```ts
import { GenClass } from "@genclass/runtime";
import { connectAgent } from "@genclass/runtime/agent";

// Next.js: process.env.NODE_ENV === "development"; webpack and others: process.env.NODE_ENV !== "production"
if (import.meta.env.DEV) {
  const rt = GenClass.init();
  connectAgent(rt);
}
```

Do not connect production builds. `connectAgent` does nothing on pages not served from this machine, and a production
build drops all of this. Do not move `GenClass.init()` out of the check without asking: there it runs for every visitor
and sends anonymous diagnostics from public hosts by default (`GenClass.init({ telemetry: false })` turns them off).

## 4. Check it works

1. Start the dev server and load one of its pages in a browser.
2. Call `genclass_status`. It should list the page as active. If no page is listed, check the browser console for a
   blocked request to `http://127.0.0.1:47357` (a Content-Security-Policy needs `connect-src http://127.0.0.1:47357`
   in development; a mock service worker must let that address through) and that the page is served from
   `localhost`, `127.0.0.1` or `*.localhost` (other dev hosts need `connectAgent(rt, { anyHost: true })` and
   `GENCLASS_AGENT_ORIGINS=http://host:port` in the server's environment).
3. If `genclass_status` says the bridge is not running because port 47357 is taken by another program, set
   `GENCLASS_AGENT_PORT` in its environment and pass the same URL to the page:
   `connectAgent(rt, { url: "http://127.0.0.1:<port>" })`.

## 5. Use

Ask for `genclass_sessions` and `genclass_heatmap` to read what real visitors did (recorded visits as stories, clicks
per element, FCP and LCP per page; both need `GENCLASS_DASHBOARD`), `genclass_issues`, `genclass_issue`,
`genclass_trace` and `genclass_performance` to read the app's production errors (ranked, then one with its stack,
mapped to the source when the app uploaded source maps), traces as waterfalls with their measured checks, and page
speed (they need `GENCLASS_DASHBOARD` too, and only read), `genclass_findings` after reproducing a bug,
`genclass_explore` after changing code that fetches or submits, `genclass_replay` to confirm a bug before fixing it and
its fix after, and `genclass_scan {url}` to audit a page for visual bugs before calling a UI change done (it needs
Playwright's Chromium: `npx playwright install chromium`, with `npm i -D playwright` first if the project has no
Playwright, after the user says yes; the same audit from a terminal is
`npx @genclass/runtime@1.0.0 scan <url> --local`). Scan only the user's own site or one they have permission to check,
never a government website. When the user only asked what broke, wait for a yes before writing a fix or a test. The
server's instructions and each tool's description say when to use what; the procedure (explore arguments, how to read a
report, what to say when done) is the `genclass` skill: `npx -y @genclass/mcp@0.2.8 init --no-link` writes it to
`.claude/skills/genclass/SKILL.md` for Claude Code and adds the server to `.mcp.json` (`--no-skill` leaves the skill
out). Without `--no-link` it also runs `npx @genclass/runtime@1.0.0 init --agent-link` in the app, which shows its diff
and asks first. In an app without GenClass that is the full `init`: it adds GenClass to production builds too, with
diagnostics and Live Watch on, and creates an app at genclass.dev, so ask the user before you run it.
`npx skills add genclass-dev/GenClass` installs the repository-root copy (`skills/genclass/SKILL.md`) through a skill
directory, with no server. More: https://github.com/genclass-dev/GenClass/tree/main/packages/mcp
