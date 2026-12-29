// `genclass symbols` (src/symbols.mjs): an Apple build's names and lines as a source map, read back with the
// collector's own decoder. Xcode's tools are played by what they printed for a real build, shortened; one test runs
// them for real, on a Mac that has them.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSourceMapIndex } from "../../../telemetry-worker/src/platform/sourcemaps.js";
import { findDsyms, lineless, mapOf, mapsOf, newestArchive, plain, readInlined, readSymbols, sourceOf, symbols } from "../src/symbols.mjs";

const UUID = "4318A5F8-EEC7-360B-8F8F-DA0BDD1BD42A";
const SYMBOLS = `CrashSample.dSYM/Contents/Resources/DWARF/Harbor [arm64, 0.000123 seconds]:
    ${UUID} /ci/dSYMs/Harbor.dSYM/Contents/Resources/DWARF/Harbor [EXECUTABLE, dSYM]
        0x0000000100000000 (  0x8000) __TEXT SEGMENT
            0x0000000100000000 (  0x1000) MACH_HEADER
            0x0000000100001000 (  0x4000) __TEXT __text
                0x0000000100001000 (    0x40) savePhoto(_:) [FUNC, EXT, LENGTH, NameNList, MangledNameNList, Merged, NList, Dwarf, FunctionStarts]
                    0x0000000100001000 (    0x20) /ci/app/Sources/Card.swift:9
                    0x0000000100001020 (    0x10) /ci/app/Sources/Card.swift:10
                    0x0000000100001030 (    0x10) /ci/app/<compiler-generated>:0
                0x0000000100001040 (    0x20) Pod.load(_:) [FUNC, LENGTH, Dwarf]
                    0x0000000100001040 (    0x20) /ci/app/Pods/Pod/Source/Pod.swift:3
            0x0000000100005000 (  0x1000) __TEXT __cstring
                0x0000000100005000 (    0x10) not a function [CONST, NameNList]
`;
const say = { out: "", err: "" };
beforeEach(() => {
  say.out = say.err = "";
  vi.spyOn(process.stdout, "write").mockImplementation((s) => ((say.out += String(s)), true));
  vi.spyOn(process.stderr, "write").mockImplementation((s) => ((say.err += String(s)), true));
});
afterEach(() => vi.restoreAllMocks());

const TRAP = 0x100001034;
const read = () => {
  const syms = readSymbols(SYMBOLS);
  const none = lineless(syms);
  const said = (a: number) =>
    a === TRAP
      ? "Swift runtime failure: Index out of range (in Harbor) (/<compiler-generated>:0)\nspecialized Array.subscript.getter (in Harbor) (/<compiler-generated>:0)\nsavePhoto(_:) (in Harbor) (/ci/app/Sources/Card.swift:9)"
      : "savePhoto(_:) (in Harbor) (/<compiler-generated>:0)";
  return mapOf(syms, readInlined(none, none.map(said).join("\n\n")), { image: "Harbor", uuid: UUID.toLowerCase(), root: "/ci/app" });
};
const at = (map: unknown, address: number) => {
  const r = buildSourceMapIndex(map);
  if (!r.ok) throw new Error(r.error);
  return r.index.originalPositionFor(1, (address - 0x100000000) / 4 + 1);
};

describe("genclass symbols: the map", () => {
  it("gives a place in the program its function, file and line", () => {
    const m = read();
    expect(at(m, 0x100001000)).toMatchObject({ source: "Sources/Card.swift", line: 9, name: "savePhoto(_:)", lib: false });
    expect(at(m, 0x100001024)).toMatchObject({ line: 10, name: "savePhoto(_:)" });
  });
  it("gives code the compiler added the line before it, and a stop its reason and the line that made the check", () => {
    const m = read();
    expect(at(m, 0x100001030)).toMatchObject({ line: 10, name: "savePhoto(_:)" });
    expect(at(m, TRAP)).toMatchObject({ line: 9, name: "savePhoto(_:)\nIndex out of range" });
  });
  it("marks a package's code as a library's, and leaves what is no function unmapped", () => {
    const m = read();
    expect(at(m, 0x100001044)).toMatchObject({ source: "Pods/Pod/Source/Pod.swift", line: 3, lib: true });
    expect(at(m, 0x100001100)).toBeNull();
    expect(at(m, 0x100005004)).toBeNull();
  });
  it("names the build, and holds no source text and no path of the machine it was built on", () => {
    const m = read();
    expect(m).toMatchObject({ version: 3, file: "Harbor", debugId: UUID.toLowerCase(), x_genclass: "native" });
    expect(m).not.toHaveProperty("sourcesContent");
    expect(JSON.stringify(m)).not.toContain("/ci/");
    expect(sourceOf("/Users/ada/secret-client/App/Main.swift", "/ci/app")).toBe("App/Main.swift");
  });
});

describe("genclass symbols: names", () => {
  it("says a function's own name, without the compiler's words", () => {
    expect(plain("partial apply for closure #1 in Card.body.getter")).toBe("closure #1 in Card.body.getter");
    expect(plain("merged generic specialization <Swift.Int> of pick(_:)")).toBe("pick(_:)");
    expect(plain("savePhoto(_:)")).toBe("savePhoto(_:)");
  });
});

describe("genclass symbols: the build", () => {
  const tmp = () => mkdtempSync(join(tmpdir(), "genclass-test-"));
  it("finds every dSYM of an archive, and the newest archive of the project in the folder", () => {
    const home = tmp();
    const root = join(home, "Library/Developer/Xcode/Archives/2026-12-28");
    for (const [i, a] of ["Harbor 1.xcarchive", "Harbor 2.xcarchive", "Other 3.xcarchive"].entries()) {
      mkdirSync(join(root, a, "dSYMs/Harbor.app.dSYM"), { recursive: true });
      utimesSync(join(root, a), 1000 + i, 1000 + i);
    }
    const cwd = join(home, "app");
    mkdirSync(join(cwd, "Harbor.xcodeproj"), { recursive: true });
    expect(newestArchive(cwd, home)).toBe(join(root, "Harbor 2.xcarchive"));
    expect(newestArchive(home, home)).toBe(join(root, "Other 3.xcarchive"));
    expect(findDsyms(join(root, "Harbor 2.xcarchive"))).toEqual([join(root, "Harbor 2.xcarchive", "dSYMs/Harbor.app.dSYM")]);
    rmSync(home, { recursive: true });
  });
  it("sends one map per image and leaves nothing behind", async () => {
    const cwd = tmp();
    mkdirSync(join(cwd, "Harbor.app.dSYM"));
    let dir = "";
    const exec = async (_: string, a: string[]) => (a[0] === "dwarfdump" ? `UUID: ${UUID} (arm64) /x/Harbor\nUUID: ${UUID.replace("4", "5")} (x86_64) /x/Harbor\n` : a[0] === "symbols" ? SYMBOLS : "");
    const code = await symbols({ cwd, words: ["Harbor.app.dSYM"] }, { platform: "darwin", exec, send: async (d: string) => ((dir = d), expect(readdirSync(d)).toEqual(["Harbor.map"]), expect(JSON.parse(readFileSync(join(d, "Harbor.map"), "utf8")).debugId).toBe(UUID.toLowerCase()), 0) });
    expect(code).toBe(0);
    expect(() => readdirSync(dir)).toThrow();
    rmSync(cwd, { recursive: true });
  });
  it("says what to do when there is nothing to read", async () => {
    const cwd = tmp();
    const send = async () => 0;
    expect(await symbols({ cwd, words: ["Nope.xcarchive"] }, { platform: "darwin", send })).toBe(2);
    expect(say.err).toContain("Nope.xcarchive is not there");
    mkdirSync(join(cwd, "Empty.xcarchive"));
    expect(await symbols({ cwd, words: ["Empty.xcarchive"] }, { platform: "darwin", send })).toBe(1);
    expect(say.err).toContain("DWARF with dSYM File");
    expect(await symbols({ cwd }, { platform: "linux", send })).toBe(1);
    expect(say.err).toContain("read on a Mac");
    rmSync(cwd, { recursive: true });
  });
  it.skipIf(process.platform !== "darwin")("reads a build Xcode's compiler just made", async () => {
    const dir = tmp();
    writeFileSync(join(dir, "main.swift"), "@inline(never) func pick(_ a: [Int], _ i: Int, _ s: String?) -> Int {\n  let n = s!.count\n  let v = a[i]\n  print(n, v)\n  return n + v\n}\nprint(pick([1], CommandLine.arguments.count, CommandLine.arguments.last))\n");
    try {
      execFileSync("xcrun", ["swiftc", "-O", "-g", "main.swift", "-o", "App"], { cwd: dir, stdio: "ignore" });
    } catch {
      rmSync(dir, { recursive: true });
      return; // no Xcode here
    }
    const maps = await mapsOf(join(dir, "App.dSYM"), { root: dir });
    expect(maps.length).toBe(1);
    // each check is on the line that made it
    const { map } = maps[0]!;
    const found: Record<string, number> = {};
    const r = buildSourceMapIndex(map);
    if (!r.ok) throw new Error(r.error);
    for (let col = 1; col < 100_000; col++) {
      const p = r.index.originalPositionFor(1, col);
      const [fn, why] = (p?.name ?? "").split("\n");
      if (why && fn === "pick(_:_:_:)") found[why] = p!.line;
    }
    expect(found["Unexpectedly found nil while unwrapping an Optional value"]).toBe(2);
    expect(found["Index out of range"]).toBe(3);
    rmSync(dir, { recursive: true });
  }, 60_000);
});
