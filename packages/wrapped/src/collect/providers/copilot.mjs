// GitHub Copilot Chat in VS Code, VS Code Insiders, VSCodium, Code - OSS and Positron (and their remote servers):
// <appData>/<Product>/User/workspaceStorage/<hash>/chatSessions/<sessionId>.json and
// <appData>/<Product>/User/globalStorage/emptyWindowChatSessions/<sessionId>.json, one session each:
// { sessionId, creationDate, requests: [{ requestId, timestamp, message: { text }, response[], modelId
// ("copilot/<model>"), promptTokens?, completionTokens?, isCanceled, result: { errorDetails, metadata:
// { promptTokens, outputTokens, resolvedModel, toolCallRounds[{ toolCalls[{ name }], thinking.tokens }] } } }] }.
// Newer versions write <sessionId>.jsonl, a log of changes: { kind: 0, v: <whole session> }, { kind: 1, k: [path], v }
// (set) and { kind: 2, k: [path], v: [items] } (append); it is replayed into the session before reading.
// What is read: the person's message text (one prompt per request), one reply per request with the model and the
// recorded tokens when present, otherwise output tokens estimated from the response's markdown (marked estimated),
// tool calls (toolCallRounds, else toolInvocationSerialized parts), errors and cancels. The workspace's project comes
// from workspace.json. Invariants: a session copied between storage folders counts once (ids are
// <sessionId>:<requestId>); files untouched since the year began are skipped.

import { basename, join } from "node:path";
import { estimateTokens, forEachLine, ls, parseLine, readJson, statSafe, sumBytes, toMs } from "../fsutil.mjs";
import { n0, vscodeUserDirs, workspaceProject } from "../share.mjs";

export const provider = "copilot";

const PRODUCTS = ["Code", "Code - Insiders", "VSCodium", "VSCodium - Insiders", "Code - OSS", "Positron"];

function sessionFiles(dir) {
  const out = [];
  for (const n of ls(dir)) {
    if (!/\.jsonl?$/.test(n)) continue;
    const p = join(dir, n);
    const s = statSafe(p);
    if (s?.isFile()) out.push({ path: p, size: s.size, mtime: s.mtimeMs });
  }
  return out;
}

export async function discover() {
  const out = [];
  for (const { product, dir } of vscodeUserDirs(PRODUCTS)) {
    const files = [];
    const wsRoot = join(dir, "workspaceStorage");
    for (const h of ls(wsRoot)) files.push(...sessionFiles(join(wsRoot, h, "chatSessions")).map((f) => ({ ...f, ws: join(wsRoot, h) })));
    files.push(...sessionFiles(join(dir, "globalStorage", "emptyWindowChatSessions")));
    if (files.length) out.push({ provider, label: `Copilot Chat (${product})`, path: dir, files, bytes: sumBytes(files) });
  }
  return out;
}

/** Sets `v` at `path` inside `obj`, creating objects and arrays on the way. */
function setPath(obj, path, v) {
  let o = obj;
  for (let i = 0; i < path.length - 1; i++) {
    const k = path[i];
    if (o[k] === null || typeof o[k] !== "object") o[k] = typeof path[i + 1] === "number" ? [] : {};
    o = o[k];
  }
  if (path.length) o[path[path.length - 1]] = v;
}

function getPath(obj, path) {
  let o = obj;
  for (const k of path) {
    if (o === null || typeof o !== "object") return undefined;
    o = o[k];
  }
  return o;
}

/** Replays one line of a .jsonl change log onto `state`; returns the new state. */
export function applyChange(state, c) {
  if (!c || typeof c !== "object") return state;
  if (c.kind === 0) return c.v && typeof c.v === "object" ? c.v : state;
  if (!Array.isArray(c.k) || c.k.length > 64) return state;
  if (c.kind === 1) {
    if (c.k.length === 0) return c.v && typeof c.v === "object" ? c.v : state;
    setPath(state, c.k, c.v);
  } else if (c.kind === 2) {
    const items = Array.isArray(c.v) ? c.v : [c.v];
    const arr = getPath(state, c.k);
    if (Array.isArray(arr)) {
      if (Number.isInteger(c.i) && c.i >= 0 && c.i < arr.length) arr.length = c.i;
      for (const it of items) arr.push(it);
    } else setPath(state, c.k, [...items]);
  } else if (c.kind === 3) {
    const parent = getPath(state, c.k.slice(0, -1));
    if (parent && typeof parent === "object") delete parent[c.k[c.k.length - 1]];
  }
  return state;
}

/** The markdown text of a response (an array of parts, or { value }). */
function responseText(resp) {
  if (!resp) return "";
  if (typeof resp === "string") return resp;
  const parts = Array.isArray(resp) ? resp : Array.isArray(resp.value) ? resp.value : [resp];
  const out = [];
  for (const p of parts) {
    if (!p || typeof p !== "object") continue;
    if (p.kind && !/^(?:markdownContent|markdownVuln)$/.test(p.kind)) continue;
    if (typeof p.value === "string") out.push(p.value);
    else if (typeof p.content?.value === "string") out.push(p.content.value);
  }
  return out.join("");
}

export async function read(source, acc, ctx = {}) {
  let estimated = false;
  const files = [...source.files].sort((a, b) => b.mtime - a.mtime);
  for (const f of files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < (ctx.since ?? 0)) continue;
    let session = null;
    if (f.path.endsWith(".jsonl")) {
      let state = {};
      await forEachLine(f.path, (buf, s, e) => {
        const c = parseLine(buf, s, e);
        if (c) state = applyChange(state, c);
      }, { onBytes: ctx.onBytes });
      session = state;
    } else {
      session = await readJson(f.path, 512 << 20);
      ctx.onBytes?.(f.size);
    }
    if (session && typeof session === "object") {
      const project = f.ws ? await workspaceProject(f.ws) : null;
      if (readSession(session, basename(f.path).replace(/\.jsonl?$/, ""), project, acc)) estimated = true;
    }
    ctx.onFile?.(f);
  }
  if (estimated) acc.note(provider, "tokens", "Copilot Chat in VS Code usually keeps no token counts: where it did not, output tokens are estimated from the answer's length (about 4 characters a token) and input tokens are not counted.");
}

/** Reads one session; returns true when any reply's tokens were estimated. */
function readSession(s, fileId, project, acc) {
  const session = s.sessionId ?? fileId;
  const t0 = toMs(s.creationDate);
  let estimated = false;
  const requests = Array.isArray(s.requests) ? s.requests : [];
  requests.forEach((r, i) => {
    if (!r || typeof r !== "object") return;
    let ts = toMs(r.timestamp);
    if (!Number.isFinite(ts)) ts = t0 + i;
    const id = `${session}:${r.requestId ?? r.id ?? i}`;
    const text = typeof r.message?.text === "string" ? r.message.text : Array.isArray(r.message?.parts) ? r.message.parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("") : "";
    if (text) acc.prompt({ provider, session, ts, text, project, id });
    const md = r.result?.metadata ?? {};
    const model = String(r.modelId ?? md.resolvedModel ?? "").replace(/^copilot\//, "") || null;
    const tools = [];
    for (const round of Array.isArray(md.toolCallRounds) ? md.toolCallRounds : []) for (const c of round?.toolCalls ?? []) if (c?.name) tools.push(c.name);
    if (!tools.length && Array.isArray(r.response)) for (const p of r.response) if (p?.kind === "toolInvocationSerialized" && p.toolId) tools.push(p.toolId);
    let reasoning = 0;
    for (const round of Array.isArray(md.toolCallRounds) ? md.toolCallRounds : []) reasoning += n0(round?.thinking?.tokens);
    const input = n0(r.promptTokens ?? md.promptTokens);
    const output = n0(r.completionTokens ?? md.outputTokens);
    const answer = responseText(r.response);
    if (input + output > 0) acc.reply({ provider, session, ts, model, input, output, reasoning, id, project, tools: tools.length ? tools : null });
    else if (answer.trim() || tools.length) {
      estimated = estimated || !!answer;
      acc.reply({ provider, session, ts, model, output: estimateTokens(answer), reasoning, estimated: !!answer, id, project, tools: tools.length ? tools : null });
    }
    const err = r.result?.errorDetails;
    if (err) {
      const m = `${err.message ?? ""} ${err.code ?? ""}`;
      acc.error({ provider, session, ts, kind: /rate.?limit|quota|429|exhausted/i.test(m) ? "rateLimit" : "api" });
    }
    if (r.isCanceled) acc.error({ provider, session, ts, kind: "interrupt" });
  });
  return estimated;
}

