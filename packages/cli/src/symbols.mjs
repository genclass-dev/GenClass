// `genclass symbols`: makes a crash in a phone or desktop app say its function, file and line. A release build has none
// of that in it. Which build it is, is found from the folder: an Android app's in symbols-android.mjs, an Apple app's
// here. Both when both are there, as in a project that makes the two apps from one source.
//
// Of an iPhone, iPad, Mac or Apple TV app, Xcode puts the names next to the build, in a .dSYM. This reads it with the
// tools that come with Xcode (`symbols` and `atos`), writes it as a source map, the format the collector already reads,
// and uploads that.
//
// The map: one generated line; a column is a place in the app's code, counted in instructions (4 bytes) from the
// start of its image. A segment gives the file, the line and, as its name, the function. Where the compiler put a stop
// for a check that failed, the name has a second line with the reason ("Unexpectedly found nil while unwrapping an
// Optional value"): in a release build that is the only place the reason exists. Its debug id is the build's UUID.
//
// The compiler puts those stops at the end of a function, with no line of their own. `atos -i` names what was written into
// what, and the first of those with a line is the line in the source that made the check.
//
// Invariants:
// - Only names, paths and line numbers leave the machine, never source text. Paths lose what is in front of the project.
// - A build is read, never changed.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { findMappings, isMapping, mapOfMapping, projectOf } from "./symbols-android.mjs";

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/** One number of a source map's mappings, Base64 VLQ. */
function vlq(n) {
  let v = n < 0 ? (-n << 1) | 1 : n << 1;
  let s = "";
  do {
    let d = v & 31;
    v >>>= 5;
    if (v) d |= 32;
    s += B64[d];
  } while (v);
  return s;
}

const run = (cmd, args) =>
  new Promise((ok, no) => {
    execFile(cmd, args, { maxBuffer: 2 ** 31 - 1, encoding: "utf8" }, (e, stdout, stderr) => (e && !stdout ? no(new Error(String(stderr || e.message).split("\n")[0])) : ok(stdout)));
  });

/** Bytes read of one part without a line; the checks of a function are in the first few. */
const PART_MAX = 1024;
const FAILURE = "Swift runtime failure: ";
const LIBRARY = /(?:^|\/)(?:SourcePackages\/checkouts|\.build\/checkouts|Pods|Carthage)\//;

/** A source's path as it is kept: from the project's folder on, else from the package's, else its last two parts. */
export function sourceOf(path, root) {
  if (root && path.startsWith(root + sep)) return path.slice(root.length + 1);
  const lib = LIBRARY.exec(path);
  if (lib) return path.slice(lib.index).replace(/^\//, "");
  return path.split("/").slice(-2).join("/");
}

/**
 * What `symbols -fullSourcePath` prints of one image, as functions with their places.
 * @returns {{ text: number, fns: { at: number, size: number, name: string, places: { at: number, size: number, file: string | null, line: number }[] }[] }}
 */
export function readSymbols(out) {
  let text = null;
  const fns = [];
  let fn = null;
  for (const l of out.split("\n")) {
    const m = /^\s*0x([0-9a-f]+) \(\s*0x([0-9a-f]+)\) (.*?)\s*$/i.exec(l);
    if (!m) continue;
    const at = parseInt(m[1], 16);
    const size = parseInt(m[2], 16);
    const rest = m[3];
    if (/^__TEXT SEGMENT/.test(rest)) {
      text ??= at;
      continue;
    }
    const f = /^(.*) \[([^\]]*)\]$/.exec(rest);
    if (f) {
      fn = /\bFUNC\b/.test(f[2]) ? { at, size, name: f[1], places: [] } : null;
      if (fn) fns.push(fn);
      continue;
    }
    const p = /^(.*):(\d+)$/.exec(rest);
    if (p && fn && at >= fn.at && at < fn.at + fn.size) fn.places.push({ at, size, file: p[1].includes("<compiler-generated>") ? null : p[1], line: Number(p[2]) });
    else if (!p) fn = null;
  }
  return { text: text ?? 0, fns: fns.sort((a, b) => a.at - b.at) };
}

/** The addresses of the code without a line: the compiler's own, where a check that failed stops. At most `max`. */
export function lineless({ fns }, max = 200_000) {
  const at = [];
  for (const f of fns) {
    for (const p of f.places) {
      if (p.file && p.line) continue;
      for (let a = p.at; a < p.at + Math.min(p.size, PART_MAX) && at.length < max; a += 4) at.push(a);
    }
  }
  return at;
}

/**
 * What `atos -i -fullPath` says of those addresses: one group of lines per address, an empty line between them, what was
 * written into what from the inside out. Of each: the line in the source, and the reason when the program stops there.
 * @returns {Map<number, { file?: string, line?: number, why?: string }>}
 */
export function readInlined(addresses, out) {
  const at = new Map();
  const groups = out.split(/\n\s*\n/);
  addresses.forEach((a, i) => {
    const lines = (groups[i] ?? "").trim().split("\n");
    const why = lines[0]?.startsWith(FAILURE) ? lines[0].slice(FAILURE.length).replace(/ \(in .*$/, "") : undefined;
    const place = lines.map((l) => /\(in [^()]*\) \((\/.+):(\d+)\)$/.exec(l)).find((m) => m && Number(m[2]) > 0 && !m[1].includes("<compiler-generated>"));
    if (place || why) at.set(a, { ...(place ? { file: place[1], line: Number(place[2]) } : {}), ...(why ? { why } : {}) });
  });
  return at;
}

/** A function's name without what the compiler says about how it made it: people know `Card.save()`, not its copies. */
export function plain(name) {
  let s = name;
  for (let i = 0; i < 6; i++) {
    const t = s.replace(/^(?:merged |specialized |partial apply (?:forwarder )?for |outlined |protocol witness for |(?:generic|function signature) (?:partial )?specialization (?:<[^>]*> )?of )/, "");
    if (t === s) break;
    s = t;
  }
  return s || name;
}

/** The source map of one image: `symbols`' functions and places, and readInlined's for the places without a line. */
export function mapOf({ text, fns }, inlined, { image, uuid, root }) {
  const sources = [];
  const libs = [];
  const names = [];
  const sIndex = new Map();
  const nIndex = new Map();
  const source = (path) => {
    let i = sIndex.get(path);
    if (i === undefined) {
      i = sources.push(sourceOf(path, root)) - 1;
      sIndex.set(path, i);
      if (LIBRARY.test(path)) libs.push(i);
    }
    return i;
  };
  const name = (s) => {
    let i = nIndex.get(s);
    if (i === undefined) nIndex.set(s, (i = names.push(s) - 1));
    return i;
  };
  const segs = [];
  let end = 0;
  for (const f of fns) {
    const known = f.places.filter((p) => p.file && p.line);
    // code the compiler added has no line of its own: it belongs to the last line before it, else to the first one
    let last = known[0];
    if (!last) continue;
    if (end && f.at > end) segs.push([end]);
    const fnName = plain(f.name);
    for (const p of f.places) {
      if (p.file && p.line) last = p;
      segs.push([p.at, source(last.file), last.line - 1, name(fnName)]);
      if (p.file && p.line) continue;
      for (let a = p.at; a < p.at + Math.min(p.size, PART_MAX); a += 4) {
        const x = inlined.get(a);
        if (!x) continue;
        const l = x.file ? x : known[0];
        segs.push([a, source(l.file), l.line - 1, name(x.why ? `${fnName}\n${x.why}` : fnName)]);
      }
    }
    end = f.at + f.size;
  }
  if (end) segs.push([end]);
  segs.sort((a, b) => a[0] - b[0]);
  const out = [];
  let [col, src, line, nm] = [0, 0, 0, 0];
  for (let i = 0; i < segs.length; i++) {
    const g = segs[i];
    // of several at one place the last says the most
    if (segs[i + 1]?.[0] === g[0]) continue;
    const c = Math.floor((g[0] - text) / 4);
    let s = vlq(c - col);
    col = c;
    if (g.length > 1) {
      s += vlq(g[1] - src) + vlq(g[2] - line) + vlq(0) + vlq(g[3] - nm);
      [, src, line, nm] = g;
    }
    out.push(s);
  }
  return { version: 3, file: image, debugId: uuid, x_genclass: "native", sources, names, ...(libs.length ? { ignoreList: libs } : {}), mappings: out.join(",") };
}

/** Every .dSYM under a folder, an archive or a .dSYM itself. */
export function findDsyms(at, depth = 6) {
  if (at.endsWith(".dSYM")) return [at];
  let list = [];
  try {
    list = readdirSync(at, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of list) {
    if (!e.isDirectory() || e.name === "node_modules" || e.name === ".git") continue;
    if (e.name.endsWith(".dSYM")) out.push(join(at, e.name));
    else if (depth > 0) out.push(...findDsyms(join(at, e.name), depth - 1));
  }
  return out;
}

/** The names of the Xcode projects in a folder, or in the one that tools for several phones put it in. */
function xcodeProjects(cwd) {
  return ["", "ios", "macos", "iosApp"].flatMap((d) => {
    try {
      return readdirSync(join(cwd, d)).filter((n) => /\.(xcodeproj|xcworkspace)$/.test(n)).map((n) => n.replace(/\.[^.]+$/, ""));
    } catch {
      return [];
    }
  });
}

/** The newest archive Xcode made: of a scheme named like a project in this folder when there is one. */
export function newestArchive(cwd, home = homedir()) {
  const root = join(home, "Library/Developer/Xcode/Archives");
  const all = [];
  let days = [];
  try {
    days = readdirSync(root);
  } catch {
    return null;
  }
  for (const d of days) {
    let list = [];
    try {
      list = readdirSync(join(root, d));
    } catch {
      continue;
    }
    for (const a of list) if (a.endsWith(".xcarchive")) all.push({ path: join(root, d, a), name: a, at: statSync(join(root, d, a)).mtimeMs });
  }
  all.sort((a, b) => b.at - a.at);
  const here = xcodeProjects(cwd);
  return (all.find((a) => here.some((h) => a.name.startsWith(`${h} `) || a.name === `${h}.xcarchive`)) ?? (here.length ? undefined : all[0]))?.path ?? null;
}

/** The maps of one .dSYM: one per architecture this format covers (64-bit ARM). */
export async function mapsOf(dsym, { root = null, exec = run } = {}) {
  const ids = [...(await exec("xcrun", ["dwarfdump", "--uuid", dsym])).matchAll(/UUID: ([0-9A-F-]{36}) \((arm64e?)\) (.+)/gi)];
  const out = [];
  for (const [, uuid, arch, file] of ids) {
    const image = basename(file.trim());
    const syms = readSymbols(await exec("xcrun", ["symbols", "-arch", arch, "-fullSourcePath", dsym]));
    if (!syms.fns.some((f) => f.places.length)) continue;
    const at = lineless(syms);
    let inlined = new Map();
    if (at.length) {
      const dir = mkdtempSync(join(tmpdir(), "genclass-"));
      try {
        writeFileSync(join(dir, "at"), at.map((a) => `0x${a.toString(16)}`).join("\n") + "\n");
        inlined = readInlined(at, await exec("xcrun", ["atos", "-i", "-fullPath", "-arch", arch, "-o", dsym, "-l", `0x${syms.text.toString(16)}`, "-f", join(dir, "at")]));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    out.push({ image, uuid: uuid.toLowerCase(), arch, functions: syms.fns.length, map: mapOf(syms, inlined, { image, uuid: uuid.toLowerCase(), root }) });
  }
  return out;
}

/**
 * `genclass symbols [build]`: the maps of a build, made and uploaded.
 * @param {{ words?: string[], cwd?: string, app?: string, json?: boolean }} o
 * @param {{ send: (dir: string) => Promise<number>, platform?: string, exec?: typeof run }} deps `send` uploads a folder of maps (platform.mjs).
 */
export async function symbols(o, deps) {
  const cwd = o.cwd ?? process.cwd();
  const fail = (s, code = 1) => {
    if (o.json) process.stdout.write(`${JSON.stringify({ ok: false, error: s })}\n`);
    else process.stderr.write(`genclass symbols: ${s}\n`);
    return code;
  };
  const mac = (deps.platform ?? process.platform) === "darwin";
  const named = o.words?.[0];
  const at = named ? resolve(cwd, named) : null;
  if (named && !existsSync(at)) return fail(`${named} is not there.`, 2);
  // a named mapping.txt, or a folder with one in it, is an Android build; anything else that is named is Apple's
  let mappings = at ? (isMapping(at) ? [at] : isMapping(join(at, "mapping.txt")) ? [join(at, "mapping.txt")] : statSync(at).isDirectory() ? findMappings(at) : []) : findMappings(cwd);
  mappings = mappings.filter(isMapping);
  if (mappings.length > BUILDS_MAX) {
    if (!o.json) process.stderr.write(`genclass symbols: only the ${BUILDS_MAX} newest of ${mappings.length} builds are sent. For another, name it: npx genclass symbols path/to/mapping.txt\n`);
    mappings = mappings.slice(0, BUILDS_MAX);
  }
  const archive = at ? (mappings.length ? null : at) : mac && (!mappings.length || xcodeProjects(cwd).length) ? newestArchive(cwd) : null;
  if (archive && !mac) return fail("an Apple build is read with Xcode's tools, so this runs on a Mac.");
  const dsyms = archive ? findDsyms(archive) : [];
  if (!mappings.length && !archive) {
    if (/^(?:build|settings)\.gradle(?:\.kts)?$/m.test(list(cwd))) return fail("no release build of this Android app yet, or one with isMinifyEnabled = false, which keeps its names and needs nothing. Build one with ./gradlew assembleRelease; then run this again.");
    return fail(`no build found here. For an Android app, run this in its folder after ./gradlew assembleRelease.${mac ? " For an Apple app, choose Product, Archive in Xcode first, or name a build: npx genclass symbols path/to/App.xcarchive" : " An Apple app's build is read on a Mac."}`);
  }
  if (!mappings.length && !dsyms.length) return fail(`no .dSYM in ${basename(archive)}. In Xcode's build settings, set Debug Information Format to "DWARF with dSYM File" for Release.`);
  const dir = mkdtempSync(join(tmpdir(), "genclass-symbols-"));
  let n = 0;
  const keep = (name, map) => {
    // an app and its extensions can share a name, and every Android build does
    const to = existsSync(join(dir, `${name}.map`)) ? join(dir, String(n)) : dir;
    mkdirSync(to, { recursive: true });
    writeFileSync(join(to, `${name}.map`), JSON.stringify(map));
    n++;
  };
  try {
    for (const m of mappings) {
      const root = projectOf(m, at && dirname(m) === at ? at : cwd);
      let read;
      try {
        read = await mapOfMapping(m, { root });
      } catch (e) {
        // one build that is no build must not keep the others back
        if (mappings.length === 1 && !dsyms.length) throw e;
        if (!o.json) process.stderr.write(`genclass symbols: ${relative(cwd, m)} is left out: ${e instanceof Error ? e.message : String(e)}\n`);
        continue;
      }
      const { map, lean, bare } = read;
      if (lean && !o.json) process.stderr.write(`genclass symbols: this app is very large, so ${bare ? "only its own functions get their names back" : "functions of its libraries are named without their lines"}.\n`);
      keep("classes.dex", map);
    }
    for (const d of dsyms) for (const m of await mapsOf(d, { root: cwd, ...(deps.exec ? { exec: deps.exec } : {}) })) keep(m.image, m.map);
    if (!n && !archive) return fail("none of these builds could be read.");
    if (!n) return fail(`nothing in ${basename(archive)} has line numbers for a 64-bit Apple device.`);
    return await deps.send(dir);
  } catch (e) {
    return fail(`this build could not be read: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Android builds read at once: an app's variants, the newest first. */
const BUILDS_MAX = 100;

function list(dir) {
  try {
    return readdirSync(dir).join("\n");
  } catch {
    return "";
  }
}
