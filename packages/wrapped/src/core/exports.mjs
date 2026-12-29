// The data exports people download from ChatGPT (Settings, Data controls, Export) and Claude.ai (Settings, Privacy,
// Export data), read into the accumulator. Isomorphic: used by the CLI's exports collector and by the browser when a
// file is dropped on the page; no node: imports.
//
// What is read:
// - ChatGPT conversations.json (newer exports may split it into conversations-000.json, conversations-001.json...):
//   [{ id / conversation_id, title, create_time (seconds), default_model_slug, mapping: { <node>: { message: { id,
//   author.role, create_time, recipient, weight, content { content_type, parts[] }, metadata { model_slug,
//   is_visually_hidden_from_conversation, is_user_system_message } } } } }]. User messages of content type text or
//   multimodal_text (their string parts) are prompts; hidden, system-context and weight-0 messages are not. Assistant
//   messages to "all" with text are replies (model_slug, else the conversation's default); assistant messages to
//   another recipient (python, web.run, dalle...) are tool calls. Every branch counts: regenerated answers happened.
// - Claude.ai conversations.json: [{ uuid, name, created_at, chat_messages[{ uuid, sender: "human" | "assistant", text,
//   content[{ type: "text", text } | { type: "tool_use", name } | { type: "thinking", thinking }], created_at }] }].
//   The export names no model.
// Exports hold no token counts: output (and visible thinking) tokens are estimated from text length, about 4
// characters a token, marked estimated, and a note says so. Message ids dedupe the same export read twice.

import { listZip, readZipEntry } from "./zip.mjs";

/** About 4 characters a token (the same rule as the CLI's collectors). */
export function estimateTokens(text) {
  return typeof text === "string" ? Math.ceil(text.length / 4) : 0;
}

/** Largest conversations file read (a JavaScript string cannot be much longer). */
export const MAX_CONVERSATIONS_BYTES = 480 * 1024 * 1024;

const base = (n) => String(n).split(/[\\/]/).pop().toLowerCase();

/** Whether a path inside an export is (one part of) its conversations. */
export function isConversationsFile(name) {
  return /(?:^|[\\/])conversations(?:-\d+)?\.json$/i.test(name) || /(?:^|[\\/])conversations[\\/][^\\/]+\.json$/i.test(name);
}

/** Which export a list of file names (a zip's entries or a folder's files) is: "chatgpt", "claude" or null. */
export function detectExport(names) {
  if (!Array.isArray(names) || !names.some(isConversationsFile)) return null;
  const b = new Set(names.map(base));
  if (b.has("chat.html") || b.has("user.json") || b.has("message_feedback.json") || b.has("shared_conversations.json") || b.has("model_comparisons.json")) return "chatgpt";
  if (b.has("users.json") || b.has("projects.json") || b.has("memories.json")) return "claude";
  return null;
}

/** Which export a parsed conversations file is, from its shape: "chatgpt", "claude" or null. */
export function detectJson(json) {
  const list = Array.isArray(json) ? json : Array.isArray(json?.conversations) ? json.conversations : null;
  const first = list?.find((c) => c && typeof c === "object");
  if (!first) return null;
  if (first.mapping && typeof first.mapping === "object") return "chatgpt";
  if (Array.isArray(first.chat_messages)) return "claude";
  return null;
}

function ms(v) {
  if (typeof v === "number" && Number.isFinite(v)) return v < 1e11 ? v * 1000 : v;
  if (typeof v === "string" && v) {
    const n = Number(v);
    if (Number.isFinite(n)) return ms(n);
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : NaN;
  }
  return NaN;
}

function partsText(parts) {
  if (!Array.isArray(parts)) return "";
  const out = [];
  for (const p of parts) {
    if (typeof p === "string") out.push(p);
    else if (p && typeof p === "object" && typeof p.text === "string" && (!p.content_type || p.content_type === "text")) out.push(p.text);
  }
  return out.join("\n");
}

/** Reads a ChatGPT export's conversations into `acc`; returns the number of conversations read. */
export function readChatGPT(json, acc) {
  const provider = "chatgpt";
  const convs = Array.isArray(json) ? json : Array.isArray(json?.conversations) ? json.conversations : [];
  let n = 0;
  for (const c of convs) {
    if (!c || typeof c !== "object" || !c.mapping || typeof c.mapping !== "object") continue;
    n++;
    const session = String(c.conversation_id ?? c.id ?? `conv-${c.create_time}`);
    const t0 = ms(c.create_time);
    for (const key of Object.keys(c.mapping)) {
      const m = c.mapping[key]?.message;
      if (!m || typeof m !== "object") continue;
      const role = m.author?.role;
      const md = m.metadata ?? {};
      if (md.is_visually_hidden_from_conversation || md.is_user_system_message || md.is_contextual_answers_system_message) continue;
      const ct = m.content?.content_type;
      let ts = ms(m.create_time);
      if (!Number.isFinite(ts)) ts = t0;
      const id = String(m.id ?? key);
      if (role === "user") {
        if (m.weight === 0 || (ct !== "text" && ct !== "multimodal_text")) continue;
        const text = partsText(m.content.parts);
        if (text) acc.prompt({ provider, session, ts, text, id });
      } else if (role === "assistant") {
        const to = m.recipient ?? "all";
        if (to !== "all") {
          if (acc.once(`${provider}:tool:${id}`)) acc.tool({ provider, session, ts, name: String(to) });
          continue;
        }
        if (ct !== "text" && ct !== "multimodal_text") continue;
        const text = partsText(m.content.parts);
        if (!text) continue;
        acc.reply({ provider, session, ts, model: md.model_slug ?? c.default_model_slug ?? null, output: estimateTokens(text), estimated: true, id });
      }
    }
  }
  if (n) acc.note(provider, "tokens", "ChatGPT's data export holds no token counts: output tokens are estimated from reply length (about 4 characters a token) and input tokens are not counted.");
  return n;
}

/** Reads a Claude.ai export's conversations into `acc`; returns the number of conversations read. */
export function readClaude(json, acc) {
  const provider = "claude-ai";
  const convs = Array.isArray(json) ? json : Array.isArray(json?.conversations) ? json.conversations : [];
  let n = 0;
  for (const c of convs) {
    if (!c || typeof c !== "object" || !Array.isArray(c.chat_messages)) continue;
    n++;
    const session = String(c.uuid ?? `conv-${c.created_at}`);
    const t0 = ms(c.created_at);
    c.chat_messages.forEach((m, i) => {
      if (!m || typeof m !== "object") return;
      let ts = ms(m.created_at);
      if (!Number.isFinite(ts)) ts = t0;
      const id = String(m.uuid ?? `${session}:${i}`);
      const blocks = Array.isArray(m.content) ? m.content : [];
      const fromBlocks = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
      const text = fromBlocks || (typeof m.text === "string" ? m.text : "");
      if (m.sender === "human") {
        if (text) acc.prompt({ provider, session, ts, text, id });
        return;
      }
      if (m.sender !== "assistant") return;
      const tools = blocks.filter((b) => b?.type === "tool_use" && b.name).map((b) => b.name);
      const thinking = blocks.filter((b) => b?.type === "thinking" && typeof b.thinking === "string").map((b) => b.thinking).join("\n");
      if (!text && !thinking && !tools.length) return;
      acc.reply({ provider, session, ts, model: null, output: estimateTokens(text), reasoning: estimateTokens(thinking), estimated: !!(text || thinking), id, tools: tools.length ? tools : null });
    });
  }
  if (n) acc.note(provider, "tokens", "Claude.ai's data export holds no token counts or model names: output tokens are estimated from reply length (about 4 characters a token) and input tokens are not counted.");
  return n;
}

/** Reads one parsed conversations file of either export (by `kind`, else by its shape). Returns { kind, conversations }. */
export function readExportJson(json, acc, kind = null) {
  const k = kind ?? detectJson(json);
  if (k === "chatgpt") return { kind: k, conversations: readChatGPT(json, acc) };
  if (k === "claude") return { kind: k, conversations: readClaude(json, acc) };
  return { kind: null, conversations: 0 };
}

/**
 * Reads an export zip held in memory: finds its conversations file(s) and reads them. `inflateRaw(u8)` decompresses
 * raw deflate (Node: zlib.inflateRawSync; browser: DecompressionStream("deflate-raw")). Returns { kind,
 * conversations, skipped } (skipped: conversation files too large to read).
 */
export async function readExportZip(u8, acc, inflateRaw) {
  const entries = listZip(u8);
  let kind = detectExport(entries.map((e) => e.name));
  const parts = entries.filter((e) => isConversationsFile(e.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
  let conversations = 0;
  let skipped = 0;
  const dec = new TextDecoder();
  for (const e of parts) {
    if (e.size > MAX_CONVERSATIONS_BYTES) {
      skipped++;
      continue;
    }
    let json;
    try {
      json = JSON.parse(dec.decode(await readZipEntry(u8, e, inflateRaw)));
    } catch {
      continue;
    }
    const r = readExportJson(json, acc, kind);
    kind = kind ?? r.kind;
    conversations += r.conversations;
  }
  return { kind, conversations, skipped };
}
