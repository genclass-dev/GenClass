// Starting a package manager (npm, pnpm, yarn, bun) so that it gets exactly the arguments it is given, on Windows too
// (owner: INSTALL).
//
// There npm, pnpm and yarn are usually batch files, which Node starts only through cmd.exe (CVE-2024-27980), and with
// `shell: true` it joins command and arguments with spaces and escapes nothing: cmd.exe eats the ^ of
// `@genclass/runtime@^0.3.2`, splits `--from C:\Users\Jane Doe\runtime.tgz` in two, and would run what follows an &.
// So a program (.exe) is started as it is, and for a batch file the line is written here, each argument escaped as
// npm (@npmcli/promise-spawn) and cross-spawn do: quoted when it has a space or a quote, then a ^ before every
// character cmd.exe reads, twice, because the batch file hands its arguments (%*) to a second parse. A line break
// cannot be escaped and is refused.
//
// The platform, the environment and the file check come in as `host`, so the tests build the Windows line anywhere.

import { spawnSync } from "node:child_process";
import { win32 } from "node:path";
import { isFile } from "./detect.mjs";

/** This machine. */
const thisHost = () => ({ platform: process.platform, env: process.env, isFile });

/** One argument as cmd.exe has to read it to hand it on unchanged: once for a program, `twice` for a batch file. */
export function cmdArgument(arg, twice = false) {
  const text = String(arg);
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new Error(`cannot be started on Windows with a line break or another control character in an argument: ${JSON.stringify(text)}`);
  let quoted = text;
  if (text === "" || /[ "]/.test(text)) {
    // the rules a program reads its command line by: backslashes count only before a quote
    quoted = '"';
    let slashes = 0;
    for (const ch of text) {
      if (ch === "\\") {
        slashes++;
        continue;
      }
      quoted += "\\".repeat(ch === '"' ? slashes * 2 + 1 : slashes) + ch;
      slashes = 0;
    }
    quoted += `${"\\".repeat(slashes * 2)}"`;
  }
  const escape = (s) => s.replace(/[ !%^&()<>|"]/g, "^$&");
  return twice ? escape(escape(quoted)) : escape(quoted);
}

/** The file cmd.exe would run for `name` on the PATH (its folders in order, in each the PATHEXT order), or null. */
function onWindowsPath(name, { env, isFile: has }) {
  const exts = String(env.PATHEXT || ".COM;.EXE;.BAT;.CMD").toLowerCase().split(";").filter(Boolean);
  for (const dir of String(env.PATH ?? env.Path ?? "").replaceAll('"', "").split(";")) {
    if (!win32.isAbsolute(dir)) continue;
    for (const ext of exts) {
      const file = win32.join(dir, name + ext);
      if (has(file)) return file;
    }
  }
  return null;
}

/**
 * What to hand to spawn, without its `shell` option, so that `name` gets exactly `args`: { file, args, verbatim }
 * (`verbatim`: windowsVerbatimArguments). `name` is a package manager's name, a constant of the caller's, never a
 * value from outside. Throws for an argument cmd.exe cannot be given.
 */
export function programCommand(name, args, host = thisHost()) {
  if (host.platform !== "win32") return { file: name, args, verbatim: false };
  const file = onWindowsPath(name, host);
  if (file && /\.(?:exe|com)$/i.test(file)) return { file, args, verbatim: false };
  // a batch file, or not on the PATH: then cmd.exe says so, in the person's language
  const line = [name, ...args.map((a) => cmdArgument(a, true))].join(" ");
  return { file: host.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

/** Runs a package manager in `cwd` with the terminal attached. Resolves as spawnSync does; `error` also when it could not be started. */
export function runProgram(name, args, cwd, host = thisHost(), run = spawnSync) {
  try {
    const c = programCommand(name, args, host);
    return run(c.file, c.args, { cwd, stdio: "inherit", shell: false, windowsVerbatimArguments: c.verbatim });
  } catch (e) {
    return { status: null, error: e instanceof Error ? e : new Error(String(e)) };
  }
}
