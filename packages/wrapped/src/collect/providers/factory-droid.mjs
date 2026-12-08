// Factory's Droid CLI: ~/.factory/sessions/**/<sessionId>.jsonl (flat in older versions, in per-project folders in
// newer ones) with a sidecar <sessionId>.settings.json. What is read:
// - jsonl lines: { type: "session_start", id, title, cwd, parent/parentSessionId } and { type: "message", id,
//   timestamp, message: { role, content[{ type: "text", text } | { type: "tool_use", name } | { type: "tool_result" }],
//   modelId } }. User text blocks are prompts (tool results and <system-reminder> blocks are not; a sub-agent session,
//   one with a parent, has no prompts of the person's); each assistant message is a reply; tool_use blocks are tool
//   calls.
// - settings: { model ("custom:" prefix dropped), tokenUsage { inputTokens, outputTokens, cacheCreationTokens,
//   cacheReadTokens, thinkingTokens } }: Droid records tokens per session, so those totals go on the session's last
//   reply. Without them, output tokens are estimated from text length.
// Invariants: files untouched since the year began are skipped; ids are <session>:<message id>.

import { basename, join } from "node:path";
import { estimateTokens, forEachLine, home, isDir, parseLine, projectName, readJson, sumBytes, toMs, walk } from "../fsutil.mjs";
import { emitWithTotals, n0 } from "../share.mjs";

export const provider = "factory-droid";

export async function discover() {
  const root = join(home(), ".factory", "sessions");
  if (!isDir(root)) return [];
  const files = walk(root, { match: (n) => n.endsWith(".jsonl"), maxDepth: 3, skip: new Set() });
  if (!files.length) return [];
  return [{ provider, label: "Droid sessions", path: root, files, bytes: sumBytes(files) }];
}

const modelOf = (m) => (typeof m === "string" && m.trim() && !/^auto$/i.test(m.trim()) ? m.trim().replace(/^custom:/, "") : null);

export async function read(source, acc, ctx = {}) {
  let estimated = false;
  for (const f of source.files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < (ctx.since ?? 0)) continue;
    const settings = (await readJson(f.path.replace(/\.jsonl$/, ".settings.json"), 16 << 20)) ?? {};
    const st = { session: basename(f.path, ".jsonl"), project: null, sub: false, n: 0, model: modelOf(settings.model) ?? modelOf(settings.effectiveFactoryRouterModel?.modelId) };
    const replies = [];
    await forEachLine(f.path, (buf, s, e) => {
      const o = parseLine(buf, s, e);
      if (!o || typeof o !== "object") return;
      st.n++;
      if (o.type === "session_start") {
        st.session = o.id ?? o.sessionId ?? st.session;
        st.project = projectName(o.cwd ?? o.workingDirectory) ?? st.project;
        st.sub = !!(o.parent ?? o.parentId ?? o.parentSessionId ?? o.isSubagent);
        return;
      }
      if (o.type !== "message" || !o.message || typeof o.message !== "object") return;
      const m = o.message;
      const ts = toMs(o.timestamp ?? m.timestamp);
      const id = `${st.session}:${o.id ?? st.n}`;
      const blocks = Array.isArray(m.content) ? m.content : typeof m.content === "string" ? [{ type: "text", text: m.content }] : [];
      if (m.role === "user") {
        if (st.sub) return;
        const text = blocks.filter((b) => b?.type === "text" && typeof b.text === "string" && !/^\s*<system-reminder>/.test(b.text)).map((b) => b.text).join("\n");
        if (text) acc.prompt({ provider, session: st.session, ts, text, project: st.project, id });
        return;
      }
      if (m.role !== "assistant") return;
      const text = blocks.filter((b) => b?.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
      const thinking = blocks.filter((b) => b?.type === "thinking" && typeof b.thinking === "string").map((b) => b.thinking).join("\n");
      const tools = blocks.filter((b) => b?.type === "tool_use" && b.name).map((b) => b.name);
      replies.push({ ts, id, model: modelOf(m.modelId) ?? st.model, text, thinking, tools: tools.length ? tools : null });
    }, { onBytes: ctx.onBytes });
    const u = settings.tokenUsage;
    const totals = u && typeof u === "object" ? { input: n0(u.inputTokens), output: n0(u.outputTokens), cacheWrite: n0(u.cacheCreationTokens), cacheRead: n0(u.cacheReadTokens), reasoning: n0(u.thinkingTokens) } : null;
    const base = { provider, session: st.session, project: st.project };
    if (totals && totals.input + totals.output + totals.cacheRead + totals.cacheWrite + totals.reasoning > 0) {
      emitWithTotals(acc, base, replies.map(({ ts, id, model, tools }) => ({ ts, id, model, tools })), totals, { ts: f.mtime, id: `${st.session}:totals`, model: st.model });
    } else {
      for (const r of replies) {
        estimated = estimated || !!(r.text || r.thinking);
        acc.reply({ ...base, ts: r.ts, id: r.id, model: r.model, output: estimateTokens(r.text), reasoning: estimateTokens(r.thinking), estimated: !!(r.text || r.thinking), tools: r.tools });
      }
    }
    ctx.onFile?.(f);
  }
  acc.note(provider, "tokens per answer", "Droid records tokens per session, not per answer: each session's tokens are counted on its last answer.");
  if (estimated) acc.note(provider, "tokens (some sessions)", "Some Droid sessions keep no token counts: their output tokens are estimated from text length.");
}
