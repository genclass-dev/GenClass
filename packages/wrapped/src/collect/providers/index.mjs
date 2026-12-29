// Every collector, in the order the scan reads them (the tools most people have first). Each entry has `provider` (an
// id from core/providers.mjs), `discover()` -> Source[] (stat and readdir only: fast, reads no content; the aider walk
// is deadline-bound and the exports check reads only a zip's tail) and `read(source, acc, ctx)` (streams the source
// into the accumulator; ctx: since, onBytes, onFile, signal). Collectors sharing a file (the Cline family, the two
// exports) export one object per provider.
import * as claudeCode from "./claude-code.mjs";
import * as codex from "./codex.mjs";
import * as opencode from "./opencode.mjs";
import * as ollama from "./ollama.mjs";
import * as cursor from "./cursor.mjs";
import * as copilot from "./copilot.mjs";
import * as copilotCli from "./copilot-cli.mjs";
import * as geminiCli from "./gemini-cli.mjs";
import * as qwenCode from "./qwen-code.mjs";
import * as antigravity from "./antigravity.mjs";
import * as windsurf from "./windsurf.mjs";
import { cline, rooCode, kiloCode } from "./cline.mjs";
import * as continueDev from "./continue.mjs";
import * as zed from "./zed.mjs";
import * as goose from "./goose.mjs";
import * as amp from "./amp.mjs";
import * as kiro from "./kiro.mjs";
import * as factoryDroid from "./factory-droid.mjs";
import * as lmStudio from "./lm-studio.mjs";
import * as jan from "./jan.mjs";
import * as aider from "./aider.mjs";
import { chatgptExports, claudeExports } from "./exports.mjs";

export const COLLECTORS = [
  claudeCode,
  codex,
  opencode,
  ollama,
  cursor,
  copilot,
  copilotCli,
  geminiCli,
  qwenCode,
  antigravity,
  windsurf,
  cline,
  rooCode,
  kiloCode,
  continueDev,
  zed,
  goose,
  amp,
  kiro,
  factoryDroid,
  lmStudio,
  jan,
  aider,
  chatgptExports,
  claudeExports,
];
