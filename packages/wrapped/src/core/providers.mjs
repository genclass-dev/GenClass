// The AI tools Wrapped knows by name: how each is shown (name, maker, colour) and what kind of tool it is. Collectors
// report under these ids; anything else shows under its own id with a neutral look.
//
// Invariants: ids are stable (a shared Wrapped stores them); colours are the tool's own feel, never its logo.

/** id -> { name, maker, kind, color } */
export const PROVIDERS = {
  "claude-code": { name: "Claude Code", maker: "Anthropic", kind: "agent", color: "#D97757" },
  codex: { name: "Codex", maker: "OpenAI", kind: "agent", color: "#10A37F" },
  cursor: { name: "Cursor", maker: "Anysphere", kind: "ide", color: "#7C8CFF" },
  copilot: { name: "GitHub Copilot", maker: "GitHub", kind: "ide", color: "#8957E5" },
  "copilot-cli": { name: "Copilot CLI", maker: "GitHub", kind: "agent", color: "#A371F7" },
  "gemini-cli": { name: "Gemini CLI", maker: "Google", kind: "agent", color: "#4C8DF6" },
  antigravity: { name: "Antigravity", maker: "Google", kind: "ide", color: "#34A853" },
  windsurf: { name: "Windsurf", maker: "Windsurf", kind: "ide", color: "#2DD4BF" },
  aider: { name: "Aider", maker: "Aider", kind: "agent", color: "#14B014" },
  opencode: { name: "OpenCode", maker: "SST", kind: "agent", color: "#F5A524" },
  cline: { name: "Cline", maker: "Cline", kind: "ide", color: "#E5E7EB" },
  "roo-code": { name: "Roo Code", maker: "Roo", kind: "ide", color: "#F472B6" },
  "kilo-code": { name: "Kilo Code", maker: "Kilo", kind: "ide", color: "#FACC15" },
  continue: { name: "Continue", maker: "Continue", kind: "ide", color: "#60A5FA" },
  zed: { name: "Zed Agent", maker: "Zed", kind: "ide", color: "#93C5FD" },
  goose: { name: "Goose", maker: "Block", kind: "agent", color: "#FB923C" },
  amp: { name: "Amp", maker: "Sourcegraph", kind: "agent", color: "#F43F5E" },
  "qwen-code": { name: "Qwen Code", maker: "Alibaba", kind: "agent", color: "#8B5CF6" },
  kiro: { name: "Kiro", maker: "AWS", kind: "ide", color: "#9F7AEA" },
  "factory-droid": { name: "Droid", maker: "Factory", kind: "agent", color: "#F97316" },
  chatgpt: { name: "ChatGPT", maker: "OpenAI", kind: "chat", color: "#19C37D" },
  "claude-ai": { name: "Claude", maker: "Anthropic", kind: "chat", color: "#CC785C" },
  ollama: { name: "Ollama", maker: "local", kind: "local", color: "#F8FAFC" },
  "lm-studio": { name: "LM Studio", maker: "local", kind: "local", color: "#6366F1" },
  jan: { name: "Jan", maker: "local", kind: "local", color: "#38BDF8" },
};

/** The display entry for a provider id (a neutral one for an id this list does not know). */
export function providerInfo(id) {
  return PROVIDERS[id] ?? { name: String(id).replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()), maker: "", kind: "agent", color: "#A1A1AA" };
}

/**
 * A model id as people say it: "claude-opus-4-5-20251101" -> "Claude Opus 4.5", "gpt-5.1-codex" -> "GPT-5.1 Codex".
 * Unknown ids come back tidied, never invented.
 */
export function modelName(id) {
  if (!id) return "Unknown model";
  let s = String(id).trim();
  s = s.replace(/^(?:anthropic|openai|google|models|accounts\/fireworks\/models|us\.anthropic|eu\.anthropic|global\.anthropic|apac\.anthropic)[./:]/i, "");
  s = s.replace(/-v\d+:\d+$/i, "").replace(/[-@]20\d{6}$/, "").replace(/-latest$/, "").replace(/\[1m\]$/i, "");
  const claude = s.match(/^claude-(?:(\d+)(?:[-.](\d+))?-)?(opus|sonnet|haiku|fable|instant)(?:-(\d+)(?:[-.](\d+))?)?/i);
  if (claude) {
    const v = claude[4] ? `${claude[4]}${claude[5] ? `.${claude[5]}` : ""}` : `${claude[1] ?? ""}${claude[2] ? `.${claude[2]}` : ""}`;
    return `Claude ${cap(claude[3])}${v ? ` ${v}` : ""}`;
  }
  const gpt = s.match(/^gpt-?([\d.]+[a-z]?)(?:-(.*))?$/i);
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${gpt[2].split("-").map(cap).join(" ")}` : ""}`;
  const o = s.match(/^(o\d)(?:-(.*))?$/i);
  if (o) return `${o[1]}${o[2] ? ` ${o[2].split("-").map(cap).join(" ")}` : ""}`;
  const gem = s.match(/^gemini-([\d.]+)-(.*)$/i);
  if (gem) return `Gemini ${gem[1]} ${gem[2].split("-").map(cap).join(" ")}`;
  return s.split(/[-_:]/).filter(Boolean).map((w) => (/^\d/.test(w) ? w : cap(w))).join(" ");
}

function cap(w) {
  if (/^(?:gpt|api|ai|llm|r1|v\d)$/i.test(w)) return w.toUpperCase();
  return w.charAt(0).toUpperCase() + w.slice(1);
}

/** The model family a price or an energy figure is looked up by. */
export function modelFamily(id) {
  const s = String(id ?? "").toLowerCase();
  if (/opus/.test(s)) return "claude-opus";
  if (/sonnet/.test(s)) return "claude-sonnet";
  if (/haiku/.test(s)) return "claude-haiku";
  if (/fable/.test(s)) return "claude-fable";
  if (/claude/.test(s)) return "claude-sonnet";
  if (/gpt-?5.*(?:mini)/.test(s)) return "gpt-5-mini";
  if (/gpt-?5.*(?:nano)/.test(s)) return "gpt-5-nano";
  if (/gpt-?5|codex/.test(s)) return "gpt-5";
  if (/gpt-?4\.1.*mini|gpt-?4o-mini/.test(s)) return "gpt-4o-mini";
  if (/gpt-?4/.test(s)) return "gpt-4o";
  if (/^o\d|\/o\d/.test(s)) return "o-series";
  if (/gemini.*flash.*lite/.test(s)) return "gemini-flash-lite";
  if (/gemini.*flash/.test(s)) return "gemini-flash";
  if (/gemini/.test(s)) return "gemini-pro";
  if (/grok/.test(s)) return "grok";
  if (/deepseek/.test(s)) return "deepseek";
  if (/qwen/.test(s)) return "qwen";
  if (/llama|mistral|gemma|phi|local|ollama|gguf|mlx/.test(s)) return "local";
  return "unknown";
}
