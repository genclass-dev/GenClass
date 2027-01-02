// The install blocks (README Install): the links carry exactly the pinned server entry each client documents, and
// the clientInfo names the clients send map to their blocks.
import { describe, expect, it } from "vitest";
import { CLIENTS, clientById, clientFor, cursorLink, cursorWebLink, gooseLink, serverConfig, vscodeLink, vscodeWebLink } from "../src/clients.js";
import { VERSION } from "../src/http.js";

const entry = serverConfig(VERSION);

describe("install links (README Install)", () => {
  it("Cursor: config is the standard base64 of the server entry without its name (docs.grok.com/build/agents-window/mcp/install-links; the cursor:// scheme is kept)", () => {
    for (const link of [cursorLink(VERSION), cursorWebLink(VERSION)]) {
      const u = new URL(link);
      expect(u.searchParams.get("name")).toBe("genclass");
      expect(JSON.parse(atob(u.searchParams.get("config")!))).toEqual(entry);
    }
    expect(cursorLink(VERSION).startsWith("cursor://anysphere.cursor-deeplink/mcp/install?")).toBe(true);
    // cursor.com's install page; /link/mcp/install answered "Unsupported Cursor link" in a browser on 2026-12-17
    expect(cursorWebLink(VERSION).startsWith("https://cursor.com/install-mcp?")).toBe(true);
    expect(cursorWebLink(VERSION)).not.toContain("/link/");
    // the docs' own example decodes the same way: {"command":"npx","args":["-y","@modelcontextprotocol/server-postgres",...]}
    expect(JSON.parse(atob("eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBnZW5jbGFzcy9tY3BAMC4xLjAiXX0="))).toEqual(serverConfig("0.1.0"));
  });

  it("VS Code: vscode:mcp/install? carries the URL-encoded entry with its name; the https redirect the entry without it", () => {
    const l = vscodeLink(VERSION);
    expect(l.startsWith("vscode:mcp/install?")).toBe(true);
    expect(JSON.parse(decodeURIComponent(l.slice("vscode:mcp/install?".length)))).toEqual({ name: "genclass", ...entry });
    expect(vscodeLink(VERSION, true).startsWith("vscode-insiders:mcp/install?")).toBe(true);
    const w = new URL(vscodeWebLink(VERSION));
    expect(w.origin + w.pathname).toBe("https://vscode.dev/redirect/mcp/install");
    expect(w.searchParams.get("name")).toBe("genclass");
    expect(JSON.parse(w.searchParams.get("config")!)).toEqual(entry);
  });

  it("Goose: cmd, one arg per argument, URL-encoded", () => {
    const u = new URL(gooseLink(VERSION));
    expect(u.protocol).toBe("goose:");
    expect(u.searchParams.get("cmd")).toBe("npx");
    expect(u.searchParams.getAll("arg")).toEqual(entry.args);
    expect(gooseLink(VERSION)).toContain("%40genclass%2Fmcp%40");
  });
});

describe("clientInfo names (initialize) and config ids", () => {
  it("maps the names clients send to their blocks", () => {
    const cases: Record<string, string> = {
      "claude-code": "claude-code",
      "claude-ai": "claude-desktop",
      "cursor-vscode": "cursor",
      Cursor: "cursor",
      "Visual Studio Code": "vscode",
      "Visual Studio Code - Insiders": "vscode",
      "codex-mcp-client": "codex",
      "gemini-cli-mcp-client": "gemini",
      "windsurf-client": "windsurf",
      Devin: "windsurf",
      Cline: "cline",
      "@cline/core": "cline",
      "goose-cli": "goose",
      "goose-desktop": "goose",
      Zed: "zed",
      "junie-client": "jetbrains",
      opencode: "opencode",
    };
    for (const [name, id] of Object.entries(cases)) expect(clientFor(name)?.id, name).toBe(id);
    expect(clientFor("test")).toBeNull();
    expect(clientFor(null)).toBeNull();
  });

  it("Grok Build: the terminal agent has its own block, the desktop app keeps Cursor's (docs.grok.com/build, 2026-12-17)", () => {
    // what `grok` sends at initialize is not documented: any name with "grok" in it is its block, Cursor's names first
    for (const name of ["grok", "Grok Build", "grok-cli"]) expect(clientFor(name)?.id, name).toBe("grok");
    expect(clientFor("cursor-vscode")?.id).toBe("cursor");
    expect(CLIENTS.map((c) => c.id).indexOf("grok")).toBe(CLIENTS.map((c) => c.id).indexOf("cursor") + 1);
    const grok = clientById("grok")!.block(VERSION);
    // the documented forms: `grok mcp add <name> -- <command>`, and [mcp_servers.<name>] with command and args
    expect(grok).toContain(`grok mcp add genclass -- npx -y @genclass/mcp@${VERSION}`);
    expect(grok).toContain("grok mcp doctor genclass");
    expect(grok).toContain(`[mcp_servers.genclass]\ncommand = "npx"\nargs = ["-y", "@genclass/mcp@${VERSION}"]`);
    expect(grok).toContain("~/.grok/config.toml");
    // no flag is invented for it, and the product's old link is not rewritten to a scheme nothing opens
    expect(grok).not.toContain("--mcp-config");
    expect(clientById("cursor")!.block(VERSION)).not.toContain("grok://");
    expect(clientById("cursor")!.block(VERSION)).toContain(".cursor/mcp.json");
  });

  it("config takes an id or a label in any case", () => {
    expect(clientById("VS Code")?.id).toBe("vscode");
    expect(clientById("claude-desktop")?.id).toBe("claude-desktop");
    expect(clientById("gemini")?.id).toBe("gemini");
    expect(clientById("Grok Build CLI")?.id).toBe("grok");
    // Cursor keeps its id under its longer label
    expect(clientById("cursor")?.label).toBe("Cursor (Grok Build desktop app)");
    expect(clientById("emacs")).toBeNull();
  });
});
