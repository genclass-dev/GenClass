// Aider: .aider.chat.history.md in each project's root (and the home folder), a markdown log that aider appends to.
// What is read, line by line:
// - "# aider chat started at YYYY-MM-DD HH:MM:SS" (local time): a new session.
// - "#### <text>" lines: what the person typed (one message may span several such lines). Slash commands are
//   commands, not prompts, except /ask, /code, /architect, /context and /chat followed by a message.
// - "> Tokens: 12k sent, 1.2k cache write, 6.1k cache hit, 1.2k received. Cost: $0.02 message, $0.10 session.": one
//   model response, with its tokens (k and M suffixes; "sent" includes the cache counts, which are split out) and the
//   cost aider computed for it (USD).
// - "> Model: <id> ..." / "> Main model: <id> ..." / "> Models: <id> ...": the session's model.
// - "> litellm.RateLimitError..." and other "> litellm...Error" lines; "> ^C" is the person interrupting.
// - assistant text (any other line): only its length, for an estimated reply when a response has no Tokens line
//   (very old versions).
// Times: the log dates sessions, not messages. When .aider.input.history sits next to the log ("# <local time>" then
// "+<line>" lines), a prompt takes the time of the matching input; otherwise it is its session's start plus one second
// per message, and the note says so.
// Finding the logs: a bounded walk (~ at depth 1, then common code folders at depth 4, hidden and DEFAULT_SKIP folders
// skipped, 3 s in all) and, on macOS, `mdfind -onlyin ~ -name` (2 s timeout) as a fast path. Results stay inside home.
// Invariants: never reads outside the logs and their input history; ids are <file>:<line number>.

import { execFile } from "node:child_process";
import { dirname, join, sep } from "node:path";
import { DEFAULT_SKIP, forEachLine, home, isDir, isFile, ls, projectName, statSafe, sumBytes, walk } from "../fsutil.mjs";

export const provider = "aider";

const NAME = ".aider.chat.history.md";
const FOLDERS = ["code", "Code", "projects", "Projects", "dev", "Dev", "Developer", "src", "repos", "Repos", "workspace", "Workspace", "workspaces", "work", "Work", "github", "GitHub", "git", "Git", "gitlab", "Documents", "Desktop", "jev", "sites", "Sites", "apps", "source", "Source", "lab", "hack", "playground", "personal", "oss", "Development"];

/** Spotlight's answer for the log's name under `h` (macOS), or [] on any trouble. */
function spotlight(h) {
  return new Promise((resolve) => {
    try {
      execFile("mdfind", ["-onlyin", h, "-name", NAME], { timeout: 2000, maxBuffer: 8 << 20 }, (_err, stdout) => {
        const prefix = h.endsWith(sep) ? h : h + sep;
        resolve(String(stdout ?? "").split("\n").filter((p) => p.endsWith(sep + NAME) && p.startsWith(prefix)));
      });
    } catch {
      resolve([]);
    }
  });
}

export async function discover({ deadlineMs = 3000 } = {}) {
  const h = home();
  const deadline = Date.now() + deadlineMs;
  const found = new Map();
  const spot = process.platform === "darwin" ? spotlight(h) : Promise.resolve([]);
  const skip = { has: (n) => DEFAULT_SKIP.has(n) || n.startsWith(".") };
  const match = (n) => n === NAME;
  for (const f of walk(h, { match, maxDepth: 1, skip, deadline })) found.set(f.path, f);
  // Only folders listed under their real names: on a case-insensitive disk "code" and "Code" are one folder.
  const names = new Set(ls(h));
  for (const d of FOLDERS) {
    const p = join(h, d);
    if (Date.now() > deadline) break;
    if (names.has(d) && isDir(p)) for (const f of walk(p, { match, maxDepth: 4, skip, deadline })) found.set(f.path, f);
  }
  for (const p of await spot) {
    if (found.has(p)) continue;
    const s = statSafe(p);
    if (s?.isFile()) found.set(p, { path: p, size: s.size, mtime: s.mtimeMs });
  }
  // One entry per file on disk (a link or another spelling of the same path counts once).
  const byInode = new Map();
  for (const f of found.values()) {
    const s = statSafe(f.path);
    const key = s ? `${s.dev}:${s.ino}` : f.path;
    if (!byInode.has(key)) byInode.set(key, f);
  }
  const files = [...byInode.values()];
  if (!files.length) return [];
  return [{ provider, label: "Aider chat histories", path: h, files, bytes: sumBytes(files) }];
}

/** "YYYY-MM-DD HH:MM:SS(.ffffff)" in local time -> ms, or NaN. */
function localTime(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/.exec(s.trim());
  if (!m) return NaN;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], m[7] ? Math.floor(Number(`0.${m[7]}`) * 1000) : 0).getTime();
}

const key = (t) => t.trim().replace(/\s+/g, " ").slice(0, 300);

/** The input history next to a log: normalised text -> sorted times. */
async function inputHistory(path) {
  const map = new Map();
  if (!isFile(path)) return map;
  let ts = NaN;
  let lines = [];
  const flush = () => {
    if (lines.length && Number.isFinite(ts)) {
      const k = key(lines.join("\n"));
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(ts);
    }
    lines = [];
  };
  await forEachLine(path, (buf, s, e) => {
    const c = buf[s];
    if (c === 0x23) {
      flush();
      ts = localTime(buf.toString("utf8", s + 2, Math.min(e, s + 40)));
    } else if (c === 0x2b) lines.push(buf.toString("utf8", s + 1, e));
  });
  flush();
  return map;
}

/** Tokens like "12k", "1.2k", "1.5M", "950". */
function tok(s) {
  if (!s) return 0;
  const m = /^([\d.,]+)\s*([kKmM]?)$/.exec(s.trim());
  if (!m) return 0;
  const v = Number(m[1].replace(/,/g, ""));
  return Math.round(v * (/k/i.test(m[2]) ? 1e3 : /m/i.test(m[2]) ? 1e6 : 1));
}

const NUM = "([\\d.,]+\\s*[kKmM]?)";
const RX_SENT = new RegExp(`${NUM} sent`);
const RX_WRITE = new RegExp(`${NUM} cache write`);
const RX_HIT = new RegExp(`${NUM} cache hit`);
const RX_RECV = new RegExp(`${NUM} received`);

export async function read(source, acc, ctx = {}) {
  let undated = false;
  for (const f of source.files) {
    if (ctx.signal?.aborted) return;
    if (f.mtime < (ctx.since ?? 0)) continue;
    const inputs = await inputHistory(join(dirname(f.path), ".aider.input.history"));
    const project = projectName(dirname(f.path));
    const st = { session: `${f.path}#0`, start: NaN, model: null, n: 0, lastTs: NaN, prompt: null, promptLine: 0, chars: 0, answered: true, sawTokens: false };
    let lineNo = 0;
    const findInput = (text, take) => {
      const arr = inputs.get(key(text));
      if (!arr?.length) return NaN;
      const from = Number.isFinite(st.start) ? st.start - 60_000 : -Infinity;
      const i = arr.findIndex((t) => t >= from);
      if (i < 0) return NaN;
      return take ? arr.splice(i, 1)[0] : arr[i];
    };
    const flushReply = () => {
      if (!st.answered && st.chars > 0) acc.reply({ provider, session: st.session, ts: st.lastTs + 1000, model: st.model, output: Math.ceil(st.chars / 4), estimated: true, id: `${f.path}:est:${st.promptLine}`, project });
      st.chars = 0;
      st.answered = true;
    };
    const flushPrompt = () => {
      if (!st.prompt) return;
      const raw = st.prompt.join("\n").trim();
      st.prompt = null;
      // "####" lines while an answer is still being written (no Tokens line since the last message) are a heading in
      // the model's answer when the log has Tokens lines, or when the input history has no such input
      if (!st.answered && (st.sawTokens || (inputs.size > 0 && !Number.isFinite(findInput(raw, false))))) {
        st.chars += raw.length;
        return;
      }
      flushReply();
      if (!raw || raw === "<blank>") return;
      let text = raw;
      if (text.startsWith("/")) {
        const m = /^\/(?:ask|code|architect|context|chat)\s+([\s\S]+)/.exec(text);
        if (!m) return;
        text = m[1];
      }
      let ts = findInput(raw, true);
      if (!Number.isFinite(ts)) {
        ts = st.start + ++st.n * 1000;
        undated = true;
      }
      st.lastTs = ts;
      st.answered = false;
      st.chars = 0;
      acc.prompt({ provider, session: st.session, ts, text, project, id: `${f.path}:${st.promptLine}` });
    };
    await forEachLine(f.path, (buf, s, e) => {
      lineNo++;
      const c0 = buf[s];
      if (c0 === 0x23 && buf[s + 1] === 0x23 && buf[s + 2] === 0x23 && buf[s + 3] === 0x23) {
        if (!st.prompt) {
          st.prompt = [];
          st.promptLine = lineNo;
        }
        st.prompt.push(buf.toString("utf8", s + 4, e).replace(/^ /, "").replace(/\s+$/, ""));
        return;
      }
      flushPrompt();
      if (c0 === 0x23 && buf.toString("utf8", s, Math.min(e, s + 24)) === "# aider chat started at ") {
        flushReply();
        st.start = localTime(buf.toString("utf8", s + 24, Math.min(e, s + 60)));
        st.session = `${f.path}#${lineNo}`;
        st.n = 0;
        st.lastTs = st.start;
        st.model = null;
        return;
      }
      if (c0 === 0x3e && buf[s + 1] === 0x20) {
        const line = buf.toString("utf8", s, Math.min(e, s + 600));
        if (line.startsWith("> Tokens:")) {
          const cacheWrite = tok(RX_WRITE.exec(line)?.[1]);
          const cacheRead = tok(RX_HIT.exec(line)?.[1]);
          const sent = tok(RX_SENT.exec(line)?.[1]);
          const cost = /Cost: \$([\d.]+) message/.exec(line);
          const ts = (Number.isFinite(st.lastTs) ? st.lastTs : st.start) + 1000;
          acc.reply({ provider, session: st.session, ts, model: st.model, input: sent >= cacheRead + cacheWrite ? sent - cacheRead - cacheWrite : sent, output: tok(RX_RECV.exec(line)?.[1]), cacheRead, cacheWrite, cost: cost ? Number(cost[1]) : null, id: `${f.path}:${lineNo}`, project });
          st.answered = true;
          st.sawTokens = true;
          st.chars = 0;
          return;
        }
        const model = /^> (?:Main model|Model|Models): (\S+)/.exec(line);
        if (model) {
          st.model = model[1].replace(/[,;]$/, "");
          return;
        }
        const ts = Number.isFinite(st.lastTs) ? st.lastTs : st.start;
        const kind = /^> litellm\.RateLimitError|^> .*\b(?:rate.?limit|429)\b/i.test(line) ? "rateLimit" : /^> litellm\.\w*Error|^> (?:Unexpected error|API Error)/i.test(line) ? "api" : /^> \^C/.test(line) ? "interrupt" : null;
        if (kind) {
          acc.error({ provider, session: st.session, ts, kind });
          st.answered = true; // no answer is coming for that message
          st.chars = 0;
        }
        return;
      }
      if (!st.answered) st.chars += e - s;
    }, { onBytes: ctx.onBytes });
    flushPrompt();
    flushReply();
    ctx.onFile?.(f);
  }
  if (undated) acc.note(provider, "times", "Aider's chat log dates sessions, not messages: messages without a matching entry in .aider.input.history are dated at their session's start.");
}
