// The names of an Android app. A release build has other names and other lines for its code than its source has;
// `npx genclass symbols` reads what the shrinker (R8) wrote down about them and uploads a smaller form of it, which is
// described in packages/cli/src/symbols-android.mjs. This looks a stack up in that form, by the rules in R8's
// doc/retrace.md, and gives the names their short, readable shape. Pure.
//
// - The classes are one string of sorted lines. A class is found by a binary search in it, so nothing is built when a
//   map is read: a map of 5 MB costs its JSON.parse and nothing more.
// - One frame of the build can stand for several in the source (code written into the place that called it), or for
//   none (code the compiler added). `frames` gives them all, in the stack's own order.
// - Nothing here throws on a broken map: a line that cannot be read is a frame that stays as it was.

/** A frame as it was raised: the class and method as the build names them, and the build's line. */
export interface R8Raw {
  fn?: string;
  line?: number;
}

/** A frame in the app's own source. */
export interface R8Place {
  /** The full class name and the method: shortJavaName makes it readable. */
  cls: string;
  method: string;
  file?: string;
  line?: number;
  app: boolean;
}

interface Group {
  from: number;
  to: number;
  /** The frame it was called through is the compiler's own. */
  made: boolean;
  /** Code shared by several places: the frame below it says which one this was. */
  outline: boolean;
  /** Frames that are not real when a missing value was found here. */
  skip: number;
  /** The line to go on from, by the line in the shared code that was called. */
  sites?: Map<number, number>;
  /** The innermost first. */
  frames: { cls: number; method: string; line: number; end: number }[];
}

/** Functions written into one place: a build has a few, a map made to be slow has thousands. */
const FRAMES_MAX = 200;
/** Characters of a map read for one stack's functions, and for one name in a message. */
const STACK_MAX = 2_000_000;
const NAME_MAX = 200_000;

/** The entries of a class's line that are about one name, at most `max` characters of them. The line is never split whole. */
function entries(row: string, name: string, max: { left: number }): string[] {
  const out: string[] = [];
  const want = `\t${name} `;
  for (let at = row.indexOf(want); at >= 0; ) {
    const end = row.indexOf("\t", at + 1);
    const s = row.slice(at + 1, end < 0 ? row.length : end);
    max.left -= s.length;
    if (max.left < 0) return [];
    out.push(s);
    at = end < 0 ? -1 : row.indexOf(want, end);
  }
  return out;
}

export class R8Index {
  private readonly places: readonly unknown[];
  private readonly classes: string;

  constructor(places: readonly unknown[], classes: string) {
    this.places = places;
    this.classes = classes;
  }

  /** What is written about a class of the build: its line. */
  private row(cls: string): string | null {
    const s = this.classes;
    let lo = 0;
    let hi = s.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const at = s.lastIndexOf("\n", mid - 1) + 1;
      const tab = s.indexOf("\t", at);
      const name = tab < 0 ? "" : s.slice(at, tab);
      let end = s.indexOf("\n", mid);
      if (end < 0) end = s.length;
      if (name === cls) return s.slice(at, end);
      if (name < cls) lo = end + 1;
      else hi = at;
    }
    return null;
  }

  /** The number of the place a class's line says it is. */
  private own(row: string): number {
    const at = row.indexOf("\t") + 1;
    const end = row.indexOf("\t", at);
    return parseInt(row.slice(at, end < 0 ? row.length : end), 36);
  }

  private place(i: number): { cls: string; file?: string; app: boolean } | null {
    const p = this.places[i];
    if (typeof p !== "string") return null;
    const [cls = "", file = "", app = ""] = p.split("\t");
    return { cls, ...(file ? { file } : {}), app: app === "1" };
  }

  /** A class's own name, by the name the build gave it. */
  className(cls: string): string | undefined {
    const r = this.row(cls);
    return r ? this.place(this.own(r))?.cls : undefined;
  }

  /** A field's or method's own name when only one of the class's has that name in the build. */
  member(cls: string, name: string, field = false): string | undefined {
    const r = this.row(cls);
    if (!r) return undefined;
    const names = new Set<string>();
    for (const x of entries(r, field ? `.${name}` : name, { left: NAME_MAX })) names.add(field ? x.slice(name.length + 2) : (groupOf(x)?.frames.at(-1)?.method ?? ""));
    if (names.size !== 1) return undefined;
    return [...names][0] || undefined;
  }

  private groups(row: string, method: string, max: { left: number }): Group[] {
    const out: Group[] = [];
    for (const x of entries(row, method, max)) {
      const g = groupOf(x);
      if (g) out.push(g);
    }
    return out;
  }

  /**
   * A stack in the source's own names. `raw` as it is kept, the caller first; the answer has one list per frame, the
   * caller first in each too: undefined for a frame of a class this map does not know. `type`: what was raised. In a
   * NullPointerException the build can have a frame the source has not; and the place an error was raised is never the
   * constructor of its own class, which Java leaves out and a build that wrote it into its caller does not.
   */
  frames(raw: readonly (R8Raw | null)[], type = ""): (R8Place[] | undefined)[] {
    const npe = type === "NullPointerException" || type === "java.lang.NullPointerException";
    const out: (R8Place[] | undefined)[] = raw.map(() => undefined);
    // from the raise out: shared code tells the frame below it where to go on from
    let carry = -1;
    let top = true;
    const max = { left: STACK_MAX };
    for (let i = raw.length - 1; i >= 0; i--) {
      const f = raw[i];
      const first: boolean = top;
      const site = carry;
      top = false;
      carry = -1;
      const dot = f?.fn?.lastIndexOf(".") ?? -1;
      if (!f?.fn || dot <= 0) continue;
      const row = this.row(f.fn.slice(0, dot));
      if (!row) continue;
      const own = this.own(row);
      const groups = this.groups(row, f.fn.slice(dot + 1), max);
      let line = f.line ?? 0;
      const find = (): Group | undefined => groups.find((g) => g.from >= 0 && line >= g.from && line <= g.to);
      let g = find();
      const on = site >= 0 ? g?.sites?.get(site) : undefined;
      if (on !== undefined) {
        line = on;
        g = find() ?? g;
      }
      if (g?.outline) {
        carry = line;
        top = first;
        out[i] = [];
        continue;
      }
      let known = !!g;
      if (!g) {
        // no line, or one the build says nothing about: the name is still known when it can only be one
        const all = groups.filter((x) => x.from < 0);
        const from = all.length ? all : groups;
        const names = new Set(from.map((x) => `${x.frames.at(-1)!.cls}#${x.frames.at(-1)!.method}`));
        if (names.size === 1) g = { ...from[0]!, skip: 0, frames: from[0]!.frames.slice(-1) };
        // a library's in a very large app (-2) has no line, and the build's is none of the source's
        known = all.length === 1 && all[0]!.from === -1 && all[0]!.frames.length === 1;
      }
      if (!g) {
        const p = this.place(own);
        if (p) out[i] = [{ cls: p.cls, method: f.fn.slice(dot + 1), ...(p.file ? { file: p.file } : {}), app: p.app }];
        continue;
      }
      let chain = g.frames;
      if (g.made) chain = chain.slice(0, -1);
      if (first && npe && g.skip) chain = chain.slice(g.skip);
      const places: R8Place[] = [];
      for (const x of chain) {
        const p = this.place(x.cls < 0 ? own : x.cls);
        if (!p) continue;
        // a method the build kept no lines of has the ones it always had
        const n = !known ? 0 : g.from < 0 ? x.line || line : x.end > x.line ? Math.min(x.end, x.line + line - g.from) : x.line;
        places.push({ cls: p.cls, method: x.method, ...(p.file ? { file: p.file } : {}), ...(n > 0 ? { line: n } : {}), app: p.app });
      }
      out[i] = places.reverse();
      // code the compiler added is no place at all: the one below it is where this was raised
      if (!places.length) top = first;
      if (first && type) {
        const own = this.className(type) ?? type;
        const made = places.findIndex((p, k) => p.cls === own && places.slice(k).every((q) => q.method === "<init>"));
        if (made > 0) places.length = made;
      }
    }
    return out;
  }
}

/** One method of a class's line. */
function groupOf(s: string): Group | null {
  const [, from, to, flags = "-", ...frames] = s.split(" ", FRAMES_MAX + 5);
  if (frames.length > FRAMES_MAX) return null;
  const g: Group = { from: Number(from), to: Number(to), made: flags.includes("s"), outline: flags.includes("o"), skip: Number(/n(\d+)/.exec(flags)?.[1] ?? 0), frames: [] };
  const sites = /p([\d=,]+)/.exec(flags)?.[1];
  if (sites) g.sites = new Map(sites.split(",").map((x) => x.split("=").map(Number) as [number, number]));
  for (const f of frames) {
    const m = /^(?:([0-9a-z]+)#)?(.+?):(\d+)(?::(\d+))?$/.exec(f);
    if (!m) return null;
    const line = Number(m[3]);
    g.frames.push({ cls: m[1] === undefined ? -1 : parseInt(m[1], 36), method: m[2]!, line, end: m[4] === undefined ? line : Number(m[4]) });
  }
  return g.frames.length && Number.isInteger(g.from) && Number.isInteger(g.to) ? g : null;
}

/** An uploaded map's R8 part: an index, or why it is not one. */
export function r8Of(v: unknown): R8Index | string {
  const r = (v ?? {}) as { places?: unknown; classes?: unknown };
  if (!Array.isArray(r.places) || typeof r.classes !== "string" || !r.classes) return "the map has no classes";
  return new R8Index(r.places, r.classes);
}

// --------------------------------------------------------------------------------------------- readable names

/**
 * A Java or Kotlin function as people write it: "Clinic.saveCard" of "dev.harbor.Clinic.saveCard", and of the names
 * Kotlin gives to what is written inside a function ("Clinic$confirm$status$1.invokeSuspend" is in "Clinic.confirm",
 * "MainActivityKt.Bookings$lambda$3$0" in "Bookings").
 */
export function shortJavaName(fn: string): string {
  const dot = fn.lastIndexOf(".");
  if (dot <= 0) return fn;
  const parts = fn.slice(fn.lastIndexOf(".", dot - 1) + 1, dot).split("$");
  let method = fn.slice(dot + 1);
  const outer: string[] = [];
  let within: string | undefined;
  // functions outside any class are in a class named after their file
  const loose = /.Kt$/.test(parts[0]!);
  for (const [i, p] of parts.entries()) {
    if (loose && i === 1 && /^[A-Za-z_]/.test(p) && p !== "lambda") {
      within = p;
      break;
    }
    // a class in a class keeps its name; a function's name, a number or "lambda" is where the source's names end
    if (i > 0 && !/^[A-Z]/.test(p)) {
      if (/^[a-z_]\w*/.test(p) && p !== "lambda" && p !== "special" && p !== "inlined") within = p;
      break;
    }
    if (p) outer.push(p);
  }
  const java = /^lambda\$(\w+)\$\d+$/.exec(method);
  method = java ? java[1]! : method.replace(/^access\$/, "").replace(/(?<=.)\$.*$/, "").replace(/(?<=\w)-(?:impl|[\w-]{7})$/, "");
  // "invoke" and "run" of a lambda say nothing: the function it was written in does
  if (within) method = within;
  const last = outer.at(-1) ?? "";
  if (loose && outer.length === 1) return method;
  if (method === "<init>" || method === "<clinit>") return last || method;
  return [...outer.slice(-2), method].filter(Boolean).join(".");
}

const simple = (cls: string): string => cls.slice(Math.max(cls.lastIndexOf("."), cls.lastIndexOf("$")) + 1) || cls;

/** An exception's name and words: the build's names given back, and Android's sentence about a missing value shortened. */
export function retitle(type: string, message: string | null, index?: R8Index): { type: string; message: string | null } {
  const own = (cls: string): string => index?.className(cls) ?? cls;
  let m = message;
  if (m) {
    const call = /^Attempt to (?:invoke \w+ method|(read from|write to) field) '\S+ ([\w$.-]+)\.([\w$<>-]+)(\([^']*\))?' on a null object reference/.exec(m);
    if (call) {
      const [, access, cls, name, args] = call;
      const member = index?.member(cls!, name!, !args) ?? name!;
      const what = shortJavaName(`${own(cls!)}.${member}`);
      m = access ? `${what} was ${access === "read from" ? "read" : "set"} on a value that is null` : `${what}() was called on a value that is null`;
    } else if (/^length=\d+; index=-?\d+$/.test(m)) {
      m = m.replace(/^length=(\d+); index=(-?\d+)$/, "Index $2 out of bounds for length $1");
    } else if (index) {
      m = m.replace(/^([\w$.]+) cannot be cast to ([\w$.]+)/, (_, a: string, b: string) => `${simple(own(a))} cannot be cast to ${simple(own(b))}`);
    }
  }
  return { type: type.includes(" ") ? type : simple(own(type)), message: m };
}
