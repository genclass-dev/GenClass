// Test personas: WrappedData for very different years of AI use, made by driving the real accumulator (model.mjs)
// with scripted, seeded events, so the shape is exactly what the collectors produce and every flag, quote and topic
// comes from real prompt text going through text.mjs.
//
// Invariants: deterministic per persona (format.mjs rng; the accumulator itself is deterministic for the same
// events); the year is fixed (2026) and every event falls inside it.

import { createAccumulator } from "../src/core/model.mjs";
import { rng } from "../src/core/format.mjs";

export const YEAR = 2026;

const WALL = `Here is the full log, please read it carefully: ${"TypeError: cannot read properties of undefined at render (app.js:42:13). ".repeat(40)}`;

/** A developer's year: fixes, corrections, rewrites, a few shouts, a lot of "continue". */
const DEV = [
  ["fix the login bug", 8],
  ["it still doesn't work, same error", 4],
  ["still not working", 3],
  ["make it better", 2],
  ["NO. I SAID THE HEADER, NOT THE FOOTER", 1],
  ["why did you delete the tests", 1],
  ["one more small change to the navbar", 2],
  ["rewrite the whole thing from scratch", 1],
  ["build me a saas", 0.5],
  ["please fix this, thanks", 2],
  ["are you sure? double-check that", 1],
  ["just do it, ship it", 1],
  ["asap, the demo is tonight", 1],
  ["continue", 6],
  ["how do I center a div with flexbox?", 1],
  ["add a react component for the pricing page", 2],
  ["write the postgres migration for the users table", 1],
  ["why is the docker build so slow?", 1],
  ["update the next.js app router layout", 1],
  ["deploy the worker to cloudflare", 1],
  ["explain this python error", 1],
  ["I swear, this is your last chance to fix the build", 0.3],
  ["sorry, my bad, I meant the other file", 0.5],
  ["WHY IS THIS STILL BROKEN!!", 0.5],
  ["damn, the tests fail again", 0.5],
  ["make it pop 🚀", 0.3],
  [WALL, 0.2],
  ["refactor everything into a monorepo", 0.3],
  ["add typescript types to the api client", 1],
  ["write tests for the checkout flow", 1],
  ["commit and open a pull request", 1],
  ["the login session expires too fast", 1],
  ["improve it", 0.5],
  ["great job, thanks!", 0.5],
  ["build a startup like uber but for dog walkers that scales to a million users", 0.2],
];

/** A calm developer: questions, features, tests; no shouting, no threats, rarely broken. */
const CALM = [
  ["add a settings page with a dark mode toggle", 3],
  ["write unit tests for the date parser", 2],
  ["what does this regex do?", 2],
  ["rename the user service to account service", 1],
  ["add pagination to the orders endpoint", 2],
  ["explain the difference between these two hooks in react", 1],
  ["fix the typo in the readme", 1],
  ["please add error handling to the upload", 1],
  ["thanks, looks good", 1],
  ["update the typescript config for strict mode", 1],
  ["can you document this function?", 1],
  ["continue", 2],
];

/** Someone who uses a chat app for writing and life admin, not code. */
const WRITING = [
  ["please rewrite this email to sound more professional, thank you", 3],
  ["draft a cover letter for a marketing job", 1],
  ["summarise this article for me please", 2],
  ["write a blog post about our bakery's new menu", 1],
  ["what's a good recipe for dinner tonight?", 1],
  ["help me plan a trip to Lisbon", 1],
  ["can you make this essay shorter?", 2],
  ["thanks, that's perfect!", 2],
  ["write a short poem for a birthday card", 1],
  ["are you sure? that doesn't sound right", 0.5],
  ["explain this like I'm five", 1],
  ["give me ten ideas for a team offsite", 1],
  ["make it better", 0.5],
  ["sorry, I meant the other paragraph", 0.3],
  ["write an email to the team about the launch", 1],
];

const CC_MIX = { input: 0.01, output: 0.035, cacheRead: 0.9, cacheWrite: 0.055, reasoning: 0 };
const CODEX_MIX = { input: 0.15, output: 0.04, cacheRead: 0.79, cacheWrite: 0, reasoning: 0.02 };
const CHAT_MIX = { input: 0.35, output: 0.65, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
const IDE_MIX = { input: 0.3, output: 0.1, cacheRead: 0.6, cacheWrite: 0, reasoning: 0 };
const CC_TOOLS = [["Read", 3], ["Edit", 3], ["Bash", 4], ["Grep", 2], ["Glob", 1], ["TodoWrite", 1], ["Task", 0.3], ["Write", 0.5], ["WebFetch", 0.2], ["mcp__github__create_pull_request", 0.2]];
const CODEX_TOOLS = [["shell", 6], ["apply_patch", 3], ["update_plan", 1]];

const hoursBetween = (a, b) => (r) => a + Math.floor(r() * (b - a + 1));
const mixHours = (parts) => (r) => {
  let x = r();
  for (const [p, a, b] of parts) {
    if (x < p) return a + Math.floor(r() * (b - a + 1));
    x -= p;
  }
  const last = parts[parts.length - 1];
  return last[1];
};

/** Active day indexes from [from, to, count] ranges (count === length means consecutive). */
function dayList(ranges) {
  const out = new Set();
  for (const [from, to, count] of ranges) {
    const len = to - from + 1;
    for (let i = 0; i < count; i++) out.add(from + Math.floor((i * len) / count));
  }
  return [...out].sort((a, b) => a - b);
}

function weighted(list, r) {
  const total = list.reduce((s, [, w]) => s + w, 0);
  let x = r() * total;
  for (const [v, w] of list) {
    x -= w;
    if (x <= 0) return v;
  }
  return list[list.length - 1][0];
}

/** Builds WrappedData from a persona spec by feeding the accumulator. */
function build(spec) {
  const r = rng(spec.seed ?? 7);
  const acc = createAccumulator({ year: YEAR, now: new Date(YEAR, 11, 31, 23).getTime(), quotes: spec.quotes !== false });
  const days = dayList(spec.days);
  const weights = days.map(() => 0.3 + r() * r() * 2.5);
  const wsum = weights.reduce((a, b) => a + b, 0);
  let left = spec.prompts;
  const perDay = weights.map((w, i) => {
    const n = i === days.length - 1 ? left : Math.min(left, Math.round((spec.prompts * w) / wsum));
    left -= n;
    return n;
  });
  const provs = spec.providers;
  const baseTokens = spec.tokens ? spec.tokens / Math.max(1, spec.prompts * (spec.replies ?? 1)) : 0;
  let pid = 0;
  for (let di = 0; di < days.length; di++) {
    const d = days[di];
    let k = perDay[di];
    let si = 0;
    while (k > 0) {
      const size = Math.min(k, Math.max(1, Math.round(spec.perSession * (0.5 + r()))));
      k -= size;
      const prov = weighted(provs.map((p) => [p, p.share]), r);
      const hour = spec.hours(r);
      let ts = new Date(YEAR, 0, 1 + d, hour, Math.floor(r() * 40)).getTime();
      const session = `${prov.id}-${d}-${si++}`;
      const project = spec.projects ? spec.projects[Math.floor(r() * spec.projects.length)] : null;
      let model = prov.models?.length ? prov.models[Math.floor(r() * prov.models.length)] : null;
      for (let j = 0; j < size; j++) {
        const text = weighted(spec.texts, r);
        acc.prompt({ provider: prov.id, session, ts, text, project, id: `p${pid++}` });
        const replies = prov.replies ?? spec.replies ?? 1;
        for (let q = 0; q < replies; q++) {
          ts += 12_000;
          if (prov.switchModels && prov.models?.length > 1 && r() < prov.switchModels) model = prov.models[Math.floor(r() * prov.models.length)];
          const tot = baseTokens * (prov.tokScale ?? 1) * (0.5 + r());
          const mix = prov.mix ?? CC_MIX;
          const tools = prov.tools && r() < (prov.toolP ?? 0.5) ? [weighted(prov.tools, r)] : null;
          acc.reply({
            provider: prov.id,
            session,
            ts,
            model,
            input: prov.noTokens ? 0 : Math.round(tot * mix.input),
            output: prov.noTokens ? 0 : Math.round(tot * mix.output),
            reasoning: prov.noTokens ? 0 : Math.round(tot * mix.reasoning),
            cacheRead: prov.noTokens ? 0 : Math.round(tot * mix.cacheRead),
            cacheWrite: prov.noTokens ? 0 : Math.round(tot * mix.cacheWrite),
            estimated: !!prov.estimated,
            tools,
            project,
          });
          const e = spec.errors ?? {};
          for (const kind of ["interrupt", "api", "rateLimit", "rejected"]) if (e[kind] && r() < e[kind]) acc.error({ provider: prov.id, session, ts: ts + 1000, kind });
        }
        ts += 60_000 * (1 + Math.floor(r() * 3));
      }
    }
  }
  for (const p of provs) acc.source({ provider: p.id, label: p.id, files: 10, bytes: 1e6, status: "read" });
  return acc.finish();
}

const SPECS = {
  barely: {
    seed: 11,
    providers: [{ id: "claude-code", share: 1, models: ["claude-sonnet-4-5-20250929"], mix: CC_MIX, tools: CC_TOOLS, toolP: 0.5 }],
    prompts: 12,
    days: [[70, 71, 2], [95, 95, 1], [130, 131, 2]],
    hours: hoursBetween(10, 15),
    tokens: 36_000,
    replies: 1,
    perSession: 3,
    texts: CALM,
  },
  heavy: {
    seed: 21,
    providers: [
      { id: "claude-code", share: 0.85, models: ["claude-opus-4-5-20251101", "claude-sonnet-4-5-20250929"], mix: CC_MIX, tools: CC_TOOLS, toolP: 0.6 },
      { id: "codex", share: 0.15, models: ["gpt-5.1-codex"], mix: CODEX_MIX, tools: CODEX_TOOLS, toolP: 0.6, tokScale: 0.6 },
    ],
    prompts: 6000,
    days: [[0, 119, 60], [120, 199, 80], [200, 364, 110]],
    hours: mixHours([[0.15, 0, 3], [0.2, 21, 23], [0.65, 9, 20]]),
    tokens: 650_000_000,
    replies: 8,
    perSession: 25,
    texts: DEV,
    errors: { interrupt: 0.004, api: 0.001, rateLimit: 0.0004, rejected: 0.001 },
    projects: ["quillfeather-api", "marlowe-dash", "tidepool-web", "brackenridge", "osprey-infra", "lumen-docs", "cobalt-mobile"],
  },
  billions: {
    seed: 31,
    providers: [
      { id: "claude-code", share: 0.7, models: ["claude-opus-4-5-20251101"], mix: CC_MIX, tools: [...CC_TOOLS, ["Task", 2]], toolP: 0.7 },
      { id: "codex", share: 0.2, models: ["gpt-5.1-codex-max"], mix: CODEX_MIX, tools: CODEX_TOOLS, toolP: 0.6 },
      { id: "cursor", share: 0.1, models: ["claude-sonnet-4-5"], mix: IDE_MIX, tools: [["edit_file", 2], ["read_file", 2], ["run_terminal_cmd", 1]], toolP: 0.4 },
    ],
    prompts: 15000,
    days: [[0, 59, 40], [60, 340, 281], [341, 364, 15]],
    hours: mixHours([[0.25, 0, 3], [0.25, 20, 23], [0.5, 8, 19]]),
    tokens: 6_200_000_000,
    replies: 12,
    perSession: 40,
    texts: DEV,
    errors: { interrupt: 0.003, api: 0.0008, rateLimit: 0.0005, rejected: 0.0008 },
    projects: Array.from({ length: 13 }, (_, i) => `zarqon-${i + 1}-service`),
  },
  claudeOnly: {
    seed: 41,
    providers: [
      { id: "claude-code", share: 0.92, models: ["claude-sonnet-4-5-20250929"], mix: CC_MIX, tools: CC_TOOLS, toolP: 0.5 },
      { id: "claude-ai", share: 0.08, models: ["claude-sonnet-4-5"], mix: CHAT_MIX, estimated: true, replies: 1, tokScale: 0.4 },
    ],
    prompts: 2500,
    days: [[10, 360, 200]],
    hours: hoursBetween(9, 15),
    tokens: 90_000_000,
    replies: 6,
    perSession: 15,
    texts: CALM,
    projects: ["halberd-monorepo"],
  },
  codexOnly: {
    seed: 51,
    providers: [{ id: "codex", share: 1, models: ["gpt-5.1-codex", "gpt-5.1-codex-max"], mix: CODEX_MIX, tools: CODEX_TOOLS, toolP: 0.7 }],
    prompts: 2000,
    days: [[30, 330, 180]],
    hours: hoursBetween(8, 18),
    tokens: 120_000_000,
    replies: 5,
    perSession: 18,
    texts: DEV,
    errors: { interrupt: 0.003, rateLimit: 0.001 },
    projects: ["vexillum-api", "vexillum-web", "vexillum-cli"],
  },
  multi: {
    seed: 61,
    providers: [
      { id: "claude-code", share: 0.35, models: ["claude-opus-4-5-20251101", "claude-sonnet-4-5-20250929", "claude-haiku-4-5"], switchModels: 0.08, mix: CC_MIX, tools: CC_TOOLS, toolP: 0.5 },
      { id: "codex", share: 0.2, models: ["gpt-5.1-codex"], mix: CODEX_MIX, tools: CODEX_TOOLS, toolP: 0.5 },
      { id: "cursor", share: 0.15, models: ["gpt-5", "claude-sonnet-4-5"], switchModels: 0.1, mix: IDE_MIX, tools: [["edit_file", 2], ["read_file", 2]], toolP: 0.4 },
      { id: "gemini-cli", share: 0.1, models: ["gemini-2.5-pro"], mix: IDE_MIX, tools: [["run_shell_command", 1], ["read_file", 1]], toolP: 0.4 },
      { id: "chatgpt", share: 0.1, models: ["gpt-5", "gpt-4o"], mix: CHAT_MIX, estimated: true, replies: 1, tokScale: 0.3 },
      { id: "ollama", share: 0.1, models: ["llama3.1:8b", "qwen2.5-coder:7b"], mix: CHAT_MIX, replies: 1, tokScale: 0.2 },
    ],
    prompts: 4000,
    days: [[0, 364, 260]],
    hours: mixHours([[0.1, 0, 3], [0.15, 6, 8], [0.75, 9, 22]]),
    tokens: 250_000_000,
    replies: 4,
    perSession: 12,
    texts: DEV,
    errors: { interrupt: 0.003, api: 0.001, rateLimit: 0.0015 },
    projects: ["peregrine-site", "kestrel-app", "merlin-bot", "harrier-lib", "falconet-game"],
  },
  chatgptNontechnical: {
    seed: 71,
    providers: [{ id: "chatgpt", share: 1, models: ["gpt-5", "gpt-4o"], mix: CHAT_MIX, estimated: true }],
    prompts: 400,
    days: [[20, 350, 120]],
    hours: hoursBetween(7, 21),
    tokens: 800_000,
    replies: 1,
    perSession: 4,
    texts: WRITING,
  },
  nightOwl: {
    seed: 81,
    providers: [{ id: "claude-code", share: 1, models: ["claude-opus-4-5-20251101"], mix: CC_MIX, tools: CC_TOOLS, toolP: 0.6 }],
    prompts: 3000,
    days: [[0, 364, 200]],
    hours: mixHours([[0.62, 0, 3], [0.38, 19, 22]]),
    tokens: 200_000_000,
    replies: 6,
    perSession: 15,
    texts: DEV,
    errors: { interrupt: 0.004 },
    projects: ["nocturne-lab", "owlery-tools"],
  },
  partial: {
    seed: 91,
    providers: [{ id: "cursor", share: 1, noTokens: true }],
    prompts: 300,
    days: [[285, 340, 30]],
    hours: hoursBetween(10, 17),
    replies: 1,
    perSession: 6,
    texts: CALM,
  },
  sensitive: {
    seed: 101,
    quotes: false,
    providers: [{ id: "claude-code", share: 1, models: ["claude-sonnet-4-5-20250929"], mix: CC_MIX, tools: CC_TOOLS, toolP: 0.5 }],
    prompts: 800,
    days: [[40, 300, 100]],
    hours: hoursBetween(9, 20),
    tokens: 20_000_000,
    replies: 4,
    perSession: 10,
    texts: DEV,
    projects: ["confidential-client-xq7"],
  },
};

/** Every persona name the tests know (plus "empty": no AI history at all). */
export const PERSONAS = [...Object.keys(SPECS), "empty"];

const cache = new Map();

/** WrappedData for a persona by name. */
export function persona(name) {
  if (cache.has(name)) return cache.get(name);
  let data;
  if (name === "empty") data = createAccumulator({ year: YEAR, now: new Date(YEAR, 11, 31, 23).getTime() }).finish();
  else if (SPECS[name]) data = build(SPECS[name]);
  else throw new Error(`unknown persona ${name}`);
  cache.set(name, data);
  return data;
}
