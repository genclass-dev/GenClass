// Qwen Code (a Gemini CLI fork): the same chat recording as Gemini CLI under ~/.qwen/tmp/<project>/chats/ and
// ~/.qwen/tmp/<project>/logs.json (older versions), and the newer JSONL sessions in
// ~/.qwen/projects/<sanitised-cwd>/chats/<session>.jsonl, one ChatRecord per line: { uuid, sessionId, timestamp, type:
// "user" | "assistant" | "tool_result" | "system", cwd, model, message: { role, parts[] }, usageMetadata:
// { promptTokenCount (includes cachedContentTokenCount), candidatesTokenCount, thoughtsTokenCount,
// cachedContentTokenCount, toolUsePromptTokenCount } }. Only "user" records with text parts are prompts; function
// calls in assistant parts are tool calls. Parsing is gemini-cli.mjs readGeminiFamily (same invariants).

import { join } from "node:path";
import { home, isDir, sumBytes } from "../fsutil.mjs";
import { findFiles, readGeminiFamily } from "./gemini-cli.mjs";

export const provider = "qwen-code";

export async function discover() {
  const root = join(home(), ".qwen");
  if (!isDir(root)) return [];
  const files = findFiles([join(root, "tmp")].filter(isDir), [join(root, "projects")].filter(isDir));
  if (!files.length) return [];
  return [{ provider, label: "Qwen Code chats", path: root, files, bytes: sumBytes(files) }];
}

export async function read(source, acc, ctx = {}) {
  return readGeminiFamily(provider, source, acc, ctx);
}
