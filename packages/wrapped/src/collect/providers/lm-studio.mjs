// LM Studio: chats in ~/.lmstudio/conversations/**/<id>.conversation.json (folders nest) and, in older versions,
// ~/.cache/lm-studio/conversations. A chat: { name, createdAt (ms), lastUsedModel { identifier,
// indexedModelIdentifier }, messages[{ currentlySelected, versions[{ role: "user", content[{ type: "text", text }] } |
// { role: "assistant", steps[{ type: "contentBlock", content[{ type: "text", text }], genInfo { identifier,
// indexedModelIdentifier, stats { promptTokensCount, predictedTokensCount, totalTokensCount } } } | { type:
// "toolStatus", ... }] }] }] } (very old versions: messages[{ role, content }]). What is read: the selected version of
// each user message is a prompt (edits the person discarded are not); every assistant version is a generation that
// happened, so each is a reply, with the stats' prompt and predicted token counts when present and otherwise output
// estimated from text length. Messages have no times: they are dated at the chat's creation, one second apart.
// Invariants: chats untouched since the year began are skipped; ids are <file>:<message>:<version>:<step>.

import { join } from "node:path";
import { estimateTokens, home, isDir, readJson, sumBytes, toMs, walk } from "../fsutil.mjs";
import { n0, textOf } from "../share.mjs";

export const provider = "lm-studio";

function roots() {
  const out = new Set();
  if (process.env.LMSTUDIO_HOME) out.add(join(process.env.LMSTUDIO_HOME, "conversations"));
  out.add(join(home(), ".lmstudio", "conversations"));
  out.add(join(home(), ".cache", "lm-studio", "conversations"));
  return [...out].filter(isDir);
}

export async function discover() {
  const out = [];
  for (const root of roots()) {
    const files = walk(root, { match: (n) => n.endsWith(".conversation.json"), maxDepth: 4, skip: new Set() });
    if (files.length) out.push({ provider, label: "LM Studio chats", path: root, files, bytes: sumBytes(files) });
  }
  return out;
}

export async function read(source, acc, ctx = {}) {
  let estimated = false;
  let chats = 0;
  for (const f of source.files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < (ctx.since ?? 0)) continue;
    const c = await readJson(f.path, 256 << 20);
    ctx.onBytes?.(f.size);
    ctx.onFile?.(f);
    if (!c || !Array.isArray(c.messages)) continue;
    chats++;
    const session = f.path;
    let t0 = toMs(c.createdAt);
    if (!Number.isFinite(t0)) t0 = f.mtime;
    const chatModel = c.lastUsedModel?.indexedModelIdentifier ?? c.lastUsedModel?.identifier ?? null;
    c.messages.forEach((m, i) => {
      if (!m || typeof m !== "object") return;
      const ts = t0 + i * 1000;
      const versions = Array.isArray(m.versions) ? m.versions : [m];
      const sel = Number.isInteger(m.currentlySelected) ? m.currentlySelected : 0;
      versions.forEach((v, j) => {
        if (!v || typeof v !== "object") return;
        const id = `${f.path}:${i}:${j}`;
        if (v.role === "user") {
          if (j !== sel) return;
          const text = textOf(v.content);
          if (text) acc.prompt({ provider, session, ts, text, id });
          return;
        }
        if (v.role !== "assistant") return;
        const steps = Array.isArray(v.steps) ? v.steps : [{ type: "contentBlock", content: v.content }];
        let any = false;
        steps.forEach((s, k) => {
          if (!s || typeof s !== "object") return;
          if (s.type === "toolStatus" || s.type === "toolCallRequest") {
            const name = s.toolCallRequest?.name ?? s.name;
            if (name && acc.once(`${provider}:tool:${id}:${k}`)) acc.tool({ provider, session, ts, name });
            return;
          }
          if (s.type !== "contentBlock") return;
          const g = s.genInfo ?? {};
          const model = g.indexedModelIdentifier ?? g.identifier ?? chatModel;
          const stats = g.stats ?? {};
          const input = n0(stats.promptTokensCount);
          const output = n0(stats.predictedTokensCount);
          const text = textOf(s.content);
          if (input + output > 0) acc.reply({ provider, session, ts, model, input, output, id: `${id}:${k}` });
          else if (text) {
            estimated = true;
            acc.reply({ provider, session, ts, model, output: estimateTokens(text), estimated: true, id: `${id}:${k}` });
          } else return;
          any = true;
        });
        if (!any && typeof v.content === "string" && v.content) {
          estimated = true;
          acc.reply({ provider, session, ts, model: chatModel, output: estimateTokens(v.content), estimated: true, id });
        }
      });
    });
  }
  if (chats) acc.note(provider, "times", "LM Studio keeps one time per chat (its creation): a chat's messages are dated then.");
  if (estimated) acc.note(provider, "tokens (some replies)", "Some LM Studio replies keep no token counts: their output tokens are estimated from text length.");
}
