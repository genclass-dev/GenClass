// `genclass symbols` for an Android app: makes a crash of a release build say its class, function, file and line. The
// build's shrinker (R8) gives everything new names and new lines, and writes what was what to mapping.txt. This reads
// that file, by the rules in R8's doc/retrace.md, and writes the parts a stack needs in a smaller form the collector
// looks things up in without reading it all (telemetry-worker/src/platform/r8.ts has the other half).
//
// The form (`"x_genclass": "r8"`, a source map without mappings, so that it is kept and found as the others are):
//   r8.places   the app's own names, each once: "<class>\t<file>\t<1: the app's own code>"
//   r8.classes  one line per renamed class, sorted by its new name:
//                 <new name>\t<index in places>[\t.<new field name> <old one>]...[\t<method>]...
//               a method is a range of lines in the new build (-1: no lines are known) and what is there, the
//               innermost first:
//                 <new name> <from> <to> <flags>[ <frame>]...
//               (-2: this map is too large for the lines of libraries, and has only the function here)
//               flags: `s` the outermost is the compiler's own, `o` shared code cut out of several places (R8 calls it an outline),
//               `n<k>`: in a NullPointerException raised here the first k frames are not real,
//               `p<line>=<line>,...`: the line to go on from, by the line in the shared code that was called. `-`: none.
//               a frame is [<index in places>#]<method>:<line>[:<line of the range's end>]
// Its debug id is the build's own: the first 32 digits of R8's pg_map_id, which every frame of the build names.
//
// Invariants: only names, paths and line numbers leave the machine, never source text. A build is read, never changed.

import { closeSync, createReadStream, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { createInterface } from "node:readline";

/** The most bytes a map may have: what the collector takes of an Android build (sourcemaps.ts R8_MAX_BYTES). */
const MAP_MAX = 16 * 1024 * 1024;
const LIBRARY = /^(?:android|androidx|java|javax|jdk|kotlin|kotlinx|dalvik|okhttp3|okio|retrofit2|dagger|coil3?|org)\.|^com\.(?:android|google|squareup|bumptech|facebook)\.|^io\.(?:ktor|reactivex)\.|^j\$\.|^dev\.genclass\.[A-Z]/;
const SKIP = new Set(["node_modules", "build", ".git", ".gradle", ".idea", ".cxx", "Pods", "DerivedData"]);

/** Every file under a folder that `want` takes, as paths from the folder. */
function walk(root, want, { depth = 14, into = () => true } = {}) {
  const out = [];
  const go = (dir, left) => {
    let list = [];
    try {
      list = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (left > 0 && into(e.name, p)) go(p, left - 1);
      } else if (want(e.name, p)) out.push(p);
    }
  };
  go(root, depth);
  return out;
}

/** The mapping files of a project's release builds, the newest first. */
export function findMappings(cwd) {
  const all = walk(cwd, (n, p) => n === "mapping.txt" && /[\\/]outputs[\\/]mapping[\\/]/.test(p), { depth: 9, into: (n) => !["node_modules", ".git", ".gradle", "Pods", "DerivedData", "src", "intermediates"].includes(n) });
  return all.map((path) => ({ path, at: statSync(path).mtimeMs })).sort((a, b) => b.at - a.at).map((x) => x.path);
}

/** The project a mapping file belongs to: the folder of its settings file, else the module's. */
export function projectOf(mapping, cwd) {
  for (let d = dirname(mapping); d !== dirname(d); d = dirname(d)) {
    try {
      if (readdirSync(d).some((n) => /^settings\.gradle(\.kts)?$/.test(n))) return d;
    } catch {
      break;
    }
  }
  return cwd;
}

const DECLARED = /^(?:[\w@()".,<> ]+ )?(?:class|interface|object|enum|record|@interface) +(\w+)/gm;

/**
 * The project's own Kotlin and Java files: which one declares a class (`classes`, by its full name), which packages are
 * the project's (`packages`), and a file by the end of its path when only one ends so (`ends`). The files are read here
 * and nowhere else: the shrinker leaves out the file of a class it took apart.
 */
export function sourcesOf(root, from = root) {
  const byEnd = new Map();
  const classes = new Map();
  const packages = new Set();
  for (const p of walk(root, (n) => /\.(kt|java)$/.test(n), { into: (n) => !SKIP.has(n) })) {
    const whole = relative(from, p).split(sep).join("/");
    // a test's file never runs in the app
    if (/(?:^|\/)src\/(?:test|androidTest)[A-Za-z]*\//.test(whole)) continue;
    // from the folder of the sources on, as a build that keeps its names says it too
    const path = whole.replace(/^(?:.*\/)?src\/[^/]+\/(?:java|kotlin)\//, "");
    const parts = path.split("/");
    for (let i = parts.length - 1; i >= 0; i--) {
      const end = parts.slice(i).join("/");
      byEnd.set(end, byEnd.has(end) ? null : path);
    }
    let text = "";
    try {
      text = readFileSync(p, "utf8");
    } catch {
      continue;
    }
    const pkg = /^\s*package +([\w.]+)/m.exec(text)?.[1] ?? "";
    if (pkg) packages.add(pkg);
    const at = pkg ? `${pkg}.` : "";
    const names = [...text.matchAll(DECLARED)].map((m) => m[1]);
    // functions outside any class are in one named after the file
    if (path.endsWith(".kt")) names.push(`${basename(path, ".kt").replace(/^[a-z]/, (c) => c.toUpperCase())}Kt`);
    for (const n of names) if (!classes.has(at + n)) classes.set(at + n, path);
  }
  return { ends: byEnd, classes, packages };
}

const MEMBER = /^ {4}(?:(\d+):(\d+):)?([^ ]+) ([^ (]+)(\([^)]*\))?(?::(\d+))?(?::(\d+))? -> (.+)$/;

/**
 * Reads a mapping file line by line.
 * @param {AsyncIterable<string> | Iterable<string>} lines
 */
export async function readMapping(lines) {
  let id = null;
  const classes = [];
  const files = new Map();
  let cls = null;
  // the method lines of one range are one group: the first is the innermost
  let group = null;
  for await (const l of lines) {
    if (l.charCodeAt(0) !== 32 && l.charCodeAt(0) !== 35) {
      const m = /^(.+) -> (.+):$/.exec(l);
      group = null;
      cls = m ? { from: m[1], to: m[2], fields: [], groups: [], made: new Set() } : null;
      if (cls) classes.push(cls);
      continue;
    }
    const c = l.indexOf("#");
    if (c >= 0 && l.slice(0, c).trim() === "") {
      const m = /^# pg_map_id: ([0-9a-f]{7,64})\s*$/i.exec(l);
      if (m) id = m[1].toLowerCase();
      if (l[c + 2] !== "{" || !cls) continue;
      let j;
      try {
        j = JSON.parse(l.slice(c + 2));
      } catch {
        continue;
      }
      if (j.id === "sourceFile" && typeof j.fileName === "string") files.set(cls.from, j.fileName);
      else if (!group) continue;
      // said once, true of the method wherever it is named in this class
      else if (j.id === "com.android.tools.r8.synthesized") cls.made.add(group.frames.at(-1).sign);
      else if (j.id === "com.android.tools.r8.outline") group.o = true;
      else if (j.id === "com.android.tools.r8.outlineCallsite") group.p = j.positions ?? {};
      else if (j.id === "com.android.tools.r8.rewriteFrame") {
        const k = /^removeInnerFrames\((\d+)\)$/.exec(j.actions?.[0] ?? "");
        if (k && j.conditions?.length === 1 && j.conditions[0] === "throws(Ljava/lang/NullPointerException;)") group.n = Number(k[1]);
      }
      continue;
    }
    const m = cls && MEMBER.exec(l);
    if (!m) continue;
    const [, a, b, , name, args, x, y, to] = m;
    if (args === undefined) {
      group = null;
      cls.fields.push([to, name]);
      continue;
    }
    // no range at all is -1: a range can begin at line 0, which is what a frame without a line has
    const from = a === undefined ? -1 : Number(a);
    const end = b === undefined ? -1 : Number(b);
    // a range without lines of its own has the build's: they were not changed
    const frame = { name, sign: name + args, line: x === undefined ? Math.max(from, 0) : Number(x), end: x === undefined ? (from >= 0 ? end : null) : y === undefined ? null : Number(y) };
    // lines of one range are one place: the innermost function first, then what it was written into
    if (group && group.to === to && group.from === from && group.end === end && from >= 0) group.frames.push(frame);
    else {
      group = { to, from, end, frames: [frame] };
      cls.groups.push(group);
    }
  }
  return { id, classes, files };
}

const b36 = (n) => n.toString(36);

/**
 * The map of a build.
 * @param {{ id: string, classes: any[], files: Map<string, string> }} read
 * @param {{ sources?: ReturnType<typeof sourcesOf>, max?: number }} o `sources`: sourcesOf the project.
 * @returns {{ map: any, lean: boolean, bare: boolean, fits: boolean }} of a build too large for `max`, `lean` has a
 *   library's functions without their lines, `bare` has no class with only a library's code; `fits` when that was enough.
 */
export function mapOfBuild({ id, classes, files }, { sources = { ends: new Map(), classes: new Map(), packages: new Set() }, max = MAP_MAX } = {}) {
  const known = new Set(classes.map((c) => c.from));
  let places = [];
  let index = new Map();
  const lineOf = (cls) => {
    const dot = cls.lastIndexOf(".");
    const pkg = dot < 0 ? "" : `${cls.slice(0, dot).replace(/\./g, "/")}/`;
    let file = files.get(cls) ?? files.get(cls.replace(/\$.*$/, ""));
    if (!file || !/\.(kt|java)$/.test(file)) file = undefined;
    const ours = sources.packages.has(cls.slice(0, Math.max(0, dot)));
    // what the project declares is its own, whatever it is called; "org." is a library's only when it is not the project's
    const declared = sources.classes.get(cls.replace(/\$.*$/, ""));
    const mine = !!declared || (ours && cls.startsWith("org.")) || !LIBRARY.test(cls);
    // Kotlin does not ask for a folder per package: in one of the project's, a file name only one file has is that file
    const own = mine ? (declared ?? (file ? (sources.ends.get(pkg + file) ?? (ours ? sources.ends.get(file) : undefined)) : undefined)) : undefined;
    // generated code has no file here, but its package is the project's
    const app = own || (mine && (!sources.packages.size || ours));
    return `${cls}\t${own ?? (file ? pkg + file : "")}\t${app ? 1 : ""}`;
  };
  const place = (cls) => {
    let i = index.get(cls);
    if (i === undefined) index.set(cls, (i = places.push(lineOf(cls)) - 1));
    return i;
  };
  /** The class a frame is in: "<class>.<method>" names it when it is another one's; R8 writes this class's own shorter. */
  const holderOf = (c, name) => {
    const holder = name.slice(0, Math.max(0, name.lastIndexOf(".")));
    return !holder || holder === c.from || (!known.has(holder) && c.from.endsWith(`.${holder}`)) ? null : holder;
  };
  const kinds = new Map();
  /** Asked before a place is given a number: a class that is left out has none. */
  const library = (cls) => {
    let is = kinds.get(cls);
    if (is === undefined) kinds.set(cls, (is = LIBRARY.test(cls) && !lineOf(cls).endsWith("\t1")));
    return is;
  };
  const build = (lean, bare) => {
    const out = [];
    for (const c of classes) {
      if (c.to.startsWith("R8$$REMOVED$$")) continue;
      // the app's own code written into a library's class is what a crash is about: such a class stays whole
      const plain = lean && library(c.from) && c.groups.every((g) => !g.o && g.frames.every((f) => library(holderOf(c, f.name) ?? c.from)));
      if (plain && bare) continue;
      const at = place(c.from);
      const parts = [c.to, b36(at)];
      for (const [to, name] of c.fields) {
        const own = name.slice(name.lastIndexOf(".") + 1);
        if (to !== own) parts.push(`.${to} ${own}`);
      }
      const had = new Set();
      for (const g of c.groups) {
        if (plain) {
          // every function the build calls so, once: when they are two, none is named
          const f = g.frames.findLast((x) => !c.made.has(x.sign)) ?? g.frames.at(-1);
          const holder = holderOf(c, f.name);
          const one = `${g.to} -2 -2 - ${holder ? `${b36(place(holder))}#` : ""}${f.name.slice(f.name.lastIndexOf(".") + 1)}:0`;
          if (!had.has(one)) parts.push(one);
          had.add(one);
          continue;
        }
        const flags = `${c.made.has(g.frames.at(-1).sign) ? "s" : ""}${g.o ? "o" : ""}${g.n ? `n${g.n}` : ""}${g.p ? `p${Object.entries(g.p).map(([k, v]) => `${k}=${v}`).join(",")}` : ""}` || "-";
        const frames = g.frames.map((f) => {
          const holder = holderOf(c, f.name);
          return `${holder ? `${b36(place(holder))}#` : ""}${f.name.slice(f.name.lastIndexOf(".") + 1)}:${f.line}${f.end !== null && f.end !== f.line ? `:${f.end}` : ""}`;
        });
        parts.push(`${g.to} ${g.from} ${g.end} ${flags} ${frames.join(" ")}`);
      }
      out.push([c.to, parts.join("\t")]);
    }
    // by code unit, as the collector compares them
    out.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return out.map((x) => x[1]).join("\n");
  };
  let last;
  for (const [lean, bare] of [[false, false], [true, false], [true, true]]) {
    places = [];
    index = new Map();
    const text = build(lean, bare);
    const map = { version: 3, file: "classes.dex", debugId: uuidOf(id), x_genclass: "r8", sources: [], names: [], mappings: "", r8: { places, classes: text } };
    last = { map, lean, bare, fits: Buffer.byteLength(JSON.stringify(map)) <= max };
    if (last.fits) break;
  }
  return last;
}

/** An R8 map id as the UUID its map is kept under: the same as sdks/android Frames.java `uuid`. */
export function uuidOf(id) {
  const h = `${id}${"0".repeat(32)}`.slice(0, 32).toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** R8 wrote this file: its first lines say so, and whether it has a build's id. */
export function isMapping(path) {
  let fd;
  try {
    fd = openSync(path, "r");
    const b = Buffer.alloc(4096);
    const s = b.toString("utf8", 0, readSync(fd, b, 0, 4096, 0));
    return /^# compiler: (?:R8|D8)/m.test(s);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The map of one mapping file. */
export async function mapOfMapping(path, { root, from = root } = {}) {
  const read = await readMapping(createInterface({ input: createReadStream(path, "utf8"), crlfDelay: Infinity }));
  if (!read.id) throw new Error(`${basename(path)} has no pg_map_id: it was not written by R8`);
  const { map, lean, bare, fits } = mapOfBuild(read, { ...(root ? { sources: sourcesOf(root, from) } : {}) });
  if (!fits) throw new Error(`the names of its own code are over ${MAP_MAX / 1024 / 1024} MiB`);
  return { map, lean, bare, classes: read.classes.length };
}
