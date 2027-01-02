// `genclass symbols` for an Android app (src/symbols-android.mjs): R8's mapping file as the collector's map, read back
// with the collector's own lookup (telemetry-worker/src/platform/r8.ts). The mapping is made by hand after a real one,
// with each case of R8's doc/retrace.md once: code written into its caller, a method the compiler made, shared code cut
// out of two places, a frame that is not real when a value was missing, and a class that was taken apart. On real builds
// the two are compared with Google's own `retrace`: sdks/android/README.md.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { R8Index } from "../../../telemetry-worker/src/platform/r8.js";
import { parseSourceMap } from "../../../telemetry-worker/src/platform/sourcemaps.js";
import { findMappings, isMapping, mapOfBuild, readMapping, sourcesOf, uuidOf } from "../src/symbols-android.mjs";
import { symbols } from "../src/symbols.mjs";

const ID = "e9e28016d783ebf5b5aaedfe9f0fab38aee7deaedbc84080417706364abe52e8";
const NPE = '      # {"id":"com.android.tools.r8.rewriteFrame","conditions":["throws(Ljava/lang/NullPointerException;)"],"actions":["removeInnerFrames(1)"]}';
const MADE = '      # {"id":"com.android.tools.r8.synthesized"}';
const mapping = (id = ID) => `# compiler: R8
# compiler_version: 9.5.29
# {"id":"com.android.tools.r8.mapping","version":"2.2"}
# pg_map_id: ${id}
androidx.gone.Thing -> R8$$REMOVED$$CLASS$$0:
# {"id":"sourceFile","fileName":"Thing.kt"}
androidx.compose.Clickable$$ExternalSyntheticLambda0 -> b9:
# {"id":"sourceFile","fileName":"R8$$SyntheticClass"}
# {"id":"com.android.tools.r8.synthesized"}
    1:4:void dev.harbor.Clinic.saveCard(dev.harbor.Booking):27:27 -> run
    1:4:void dev.harbor.Clinic.open$lambda$0(dev.harbor.Clinic):62 -> run
    1:4:void Clickable$$ExternalSyntheticLambda0.run():0 -> run
${MADE}
    5:9:void dev.harbor.Clinic.saveCard(dev.harbor.Booking):30:34 -> run
    5:9:void Clickable$$ExternalSyntheticLambda0.run():0 -> run
dev.harbor.Booking -> Z:
# {"id":"sourceFile","fileName":"Clinic.kt"}
    java.lang.String name -> a
    1:3:void <init>(java.lang.String):12:14 -> <init>
    1:1:java.lang.String getName():12:12 -> a
    2:6:int dev.harbor.Clock.minutes(java.lang.String):8:8 -> b
    2:6:int length():20 -> b
${NPE}
dev.harbor.MainActivity -> dev.harbor.MainActivity:
# {"id":"sourceFile","fileName":"MainActivity.kt"}
    1:5:void onCreate(android.os.Bundle):40:44 -> onCreate
    10:12:java.lang.String label():0:0 -> c
      # {"id":"com.android.tools.r8.outlineCallsite","positions":{"1":20,"4":21},"outline":"La0;a(I)Ljava/lang/String;"}
    20:20:java.lang.String label():50:50 -> c
    21:21:java.lang.String label():51:51 -> c
    void plain(int) -> d
    0:3:void onStop():60:60 -> e
    0:3:void onPause():55 -> e
    4:4:void onStop():61:61 -> e
dev.harbor.NoSlot -> d1:
# {"id":"sourceFile","fileName":"Clinic.kt"}
    1:2:void <init>(java.lang.String):16:16 -> <init>
    3:6:void <init>(java.lang.String):16:16 -> a
    3:6:void dev.harbor.Clinic.move(dev.harbor.Booking):71 -> a
x.Shared$$ExternalSyntheticOutline0 -> a0:
# {"id":"sourceFile","fileName":"R8$$SyntheticClass"}
    1:7:java.lang.String Shared$$ExternalSyntheticOutline0.m(int):0:0 -> a
${MADE}
      # {"id":"com.android.tools.r8.outline"}
`;

const dirs: string[] = [];
const project = (id = ID) => {
  const dir = mkdtempSync(join(tmpdir(), "genclass-android-"));
  dirs.push(dir);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  put("settings.gradle.kts", "");
  put("app/src/main/java/dev/harbor/Clinic.kt", "package dev.harbor\n\nclass Booking(val name: String)\ninternal data class Clinic(val x: Int)\nclass NoSlot(m: String) : Exception(m)\n");
  put("app/src/main/kotlin/clock.kt", "package dev.harbor\n\nobject Clock { fun minutes(s: String) = 1 }\n");
  put("app/src/main/java/dev/harbor/MainActivity.kt", "package dev.harbor\nclass MainActivity : Activity()\n");
  put("app/src/test/java/dev/harbor/ClinicTest.kt", "package dev.harbor\nclass NotThis\n");
  put("app/build/generated/dev/harbor/BuildConfig.java", "package dev.harbor;\npublic final class BuildConfig {}\n");
  put("app/build/outputs/mapping/release/mapping.txt", mapping(id));
  return dir;
};
const say = { out: "", err: "" };
beforeEach(() => {
  say.out = say.err = "";
  vi.spyOn(process.stdout, "write").mockImplementation((s) => ((say.out += String(s)), true));
  vi.spyOn(process.stderr, "write").mockImplementation((s) => ((say.err += String(s)), true));
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const index = async (max?: number) => {
  const { map, lean } = mapOfBuild((await readMapping(mapping().split("\n"))) as never, { sources: sourcesOf(project()), ...(max ? { max } : {}) });
  const r = parseSourceMap(JSON.stringify(map));
  if (!r.ok || !r.index.r8) throw new Error("not a map of an Android app");
  return { r8: r.index.r8 as R8Index, map, lean };
};
/** A stack, the raise first, as one line per real frame: the raise first too. */
const real = (r8: R8Index, stack: [string, number][], type = "") =>
  r8.frames(stack.map(([fn, line]) => ({ fn, line })).reverse(), type)
    .flatMap((x) => x ?? [{ cls: "?", method: "?", app: false }])
    .reverse()
    .map((p) => `${p.app ? "* " : ""}${p.cls.replace("dev.harbor.", "")}.${p.method}${p.file ? ` ${p.file}` : ""}${p.line ? `:${p.line}` : ""}`);

describe("genclass symbols, Android: the names", () => {
  it("gives one frame of the build back as the functions that were written into it, without the compiler's own", async () => {
    const { r8 } = await index();
    expect(real(r8, [["b9.run", 3]])).toEqual(["* Clinic.saveCard dev/harbor/Clinic.kt:27", "* Clinic.open$lambda$0 dev/harbor/Clinic.kt:62"]);
    // said of the method once, true of it at every line; and a range of lines counts on from its first
    expect(real(r8, [["b9.run", 7]])).toEqual(["* Clinic.saveCard dev/harbor/Clinic.kt:32"]);
  });
  it("finds the file of a class the shrinker took apart, by the file that declares it", async () => {
    const { r8 } = await index();
    // Clinic has no line of its own in the mapping, and Clock is in a file of another name
    expect(real(r8, [["Z.b", 2]])).toEqual(["* Clock.minutes clock.kt:8", "* Booking.length dev/harbor/Clinic.kt:20"]);
  });
  it("takes out a frame that is not real when a value was missing, and only then", async () => {
    const { r8 } = await index();
    expect(real(r8, [["Z.b", 2]], "NullPointerException")).toEqual(["* Booking.length dev/harbor/Clinic.kt:20"]);
    expect(real(r8, [["a0.a", 1], ["Z.b", 2]], "IllegalStateException")).toHaveLength(2);
    // under another frame it is real
    expect(real(r8, [["dev.harbor.MainActivity.onCreate", 1], ["Z.b", 2]], "NullPointerException")).toHaveLength(3);
  });
  it("goes on from code shared by two places to the one that called it", async () => {
    const { r8 } = await index();
    expect(real(r8, [["a0.a", 1], ["dev.harbor.MainActivity.c", 10]])).toEqual(["* MainActivity.label dev/harbor/MainActivity.kt:50"]);
    expect(real(r8, [["a0.a", 4], ["dev.harbor.MainActivity.c", 11]])).toEqual(["* MainActivity.label dev/harbor/MainActivity.kt:51"]);
  });
  it("never says an error was raised in the constructor of its own class", async () => {
    const { r8 } = await index();
    expect(real(r8, [["d1.a", 4]], "d1")).toEqual(["* Clinic.move dev/harbor/Clinic.kt:71"]);
    expect(real(r8, [["d1.a", 4]], "IllegalStateException")).toHaveLength(2);
  });
  it("knows a name without its line, a method without lines, and says nothing of what it does not know", async () => {
    const { r8 } = await index();
    expect(real(r8, [["dev.harbor.MainActivity.onCreate", 0]])).toEqual(["* MainActivity.onCreate dev/harbor/MainActivity.kt"]);
    expect(real(r8, [["dev.harbor.MainActivity.d", 9]])).toEqual(["* MainActivity.plain dev/harbor/MainActivity.kt:9"]);
    // a range can begin at line 0, which is what a frame without a line has
    expect(real(r8, [["dev.harbor.MainActivity.e", 0]])).toEqual(["* MainActivity.onStop dev/harbor/MainActivity.kt:60", "* MainActivity.onPause dev/harbor/MainActivity.kt:55"]);
    // the compiler's own code is no place, with its line or without
    expect(real(r8, [["a0.a", 0], ["dev.harbor.MainActivity.onCreate", 2]])).toEqual(["* MainActivity.onCreate dev/harbor/MainActivity.kt:41"]);
    expect(real(r8, [["b9.run", 0]])).toEqual([]);
    expect(r8.frames([{ fn: "zz.a", line: 1 }, { fn: "nothing" }, {}, null])).toEqual([undefined, undefined, undefined, undefined]);
    expect([r8.className("Z"), r8.className("a0"), r8.className("b9"), r8.className("a"), r8.className("zz")]).toEqual(["dev.harbor.Booking", "x.Shared$$ExternalSyntheticOutline0", "androidx.compose.Clickable$$ExternalSyntheticLambda0", undefined, undefined]);
    expect([r8.member("Z", "a", true), r8.member("Z", "a"), r8.member("Z", "b", true)]).toEqual(["name", "getName", undefined]);
  });
});

describe("genclass symbols, Android: the map", () => {
  it("names the build as its frames do, and holds no source text and no path of the machine", async () => {
    const { map } = await index();
    expect(map).toMatchObject({ version: 3, file: "classes.dex", debugId: "e9e28016-d783-ebf5-b5aa-edfe9f0fab38", x_genclass: "r8" });
    expect(JSON.stringify(map)).not.toMatch(/tmpdir|genclass-android-|val name|app\/src/);
    expect(uuidOf("ab12cd3")).toBe("ab12cd30-0000-0000-0000-000000000000");
  });
  it("leaves out the lines of libraries when an app is too large, never the app's own", async () => {
    const { r8, lean } = await index(100);
    expect(lean).toBe(true);
    expect(real(r8, [["dev.harbor.MainActivity.onCreate", 3]])).toEqual(["* MainActivity.onCreate dev/harbor/MainActivity.kt:42"]);
  });
  it("names a library's function in a very large app only when it can be one, never with the build's line", async () => {
    const big = `${mapping()}okhttp3.Call -> c.d:
# {"id":"sourceFile","fileName":"Call.kt"}
    1:9:void enqueue():100:108 -> a
    10:14:void cancel():200:204 -> a
    4:8:void okhttp3.Pool.trim():31:35 -> b
    4:8:void clean():103 -> b
`;
    const make = async (max: number) => {
      const { map, lean, bare } = mapOfBuild((await readMapping(big.split("\n"))) as never, { sources: sourcesOf(project()), max });
      const r = parseSourceMap(JSON.stringify(map));
      if (!r.ok || !r.index.r8) throw new Error("no map");
      return { r8: r.index.r8 as R8Index, lean, bare, size: JSON.stringify(map).length };
    };
    const whole = await make(1e6);
    const small = await make(whole.size - 1);
    expect([whole.lean, small.lean, small.bare]).toEqual([false, true, false]);
    // larger still: a library's class has the name the build gave it, the app's own code is as it was
    const bare = await make(small.size - 1);
    expect([bare.lean, bare.bare]).toEqual([true, true]);
    expect(real(bare.r8, [["c.d.a", 12]])).toEqual(["?.?"]);
    expect(real(bare.r8, [["b9.run", 3], ["dev.harbor.MainActivity.onCreate", 3]])).toEqual(real(whole.r8, [["b9.run", 3], ["dev.harbor.MainActivity.onCreate", 3]]));
    expect(real(whole.r8, [["c.d.a", 12]])).toEqual(["okhttp3.Call.cancel okhttp3/Call.kt:202"]);
    expect(real(small.r8, [["c.d.a", 12]])).toEqual(["okhttp3.Call.a okhttp3/Call.kt"]);
    expect(real(small.r8, [["c.d.b", 5]])).toEqual(["okhttp3.Call.clean okhttp3/Call.kt"]);
    // the app's own functions, written into a library's class
    expect(real(small.r8, [["b9.run", 3]])).toEqual(real(whole.r8, [["b9.run", 3]]));
  });
  it("takes what the project declares as its own, whatever it is called, and nobody else's file of the same name", async () => {
    const dir = project();
    mkdirSync(join(dir, "app/src/main/java/org/harbor/util"), { recursive: true });
    writeFileSync(join(dir, "app/src/main/java/org/harbor/util/Logger.kt"), "package org.harbor.util\nclass Logger\n");
    const text = `# compiler: R8
# pg_map_id: ${ID}
org.harbor.util.Logger -> a:
# {"id":"sourceFile","fileName":"Logger.kt"}
    1:1:void log():9:9 -> a
org.harbor.util.Logger_Impl -> b:
    1:1:void log():9:9 -> a
org.koin.core.Koin -> c:
# {"id":"sourceFile","fileName":"Koin.kt"}
    1:1:void get():9:9 -> a
com.stripe.android.Logger -> d:
# {"id":"sourceFile","fileName":"Logger.kt"}
    1:1:void log():311:311 -> a
    22:24:void same() -> b
`;
    const { map } = mapOfBuild((await readMapping(text.split("\n"))) as never, { sources: sourcesOf(dir) });
    expect(map.r8.places).toEqual(["org.harbor.util.Logger\torg/harbor/util/Logger.kt\t1", "org.harbor.util.Logger_Impl\t\t1", "org.koin.core.Koin\torg/koin/core/Koin.kt\t", "com.stripe.android.Logger\tcom/stripe/android/Logger.kt\t"]);
    // a range the build says no lines of has the build's
    const r = parseSourceMap(JSON.stringify(map));
    expect(r.ok && real(r.index.r8 as R8Index, [["d.b", 23]])).toEqual(["com.stripe.android.Logger.same com/stripe/android/Logger.kt:23"]);
  });
  it("without a project next to it, takes what is no known library as the app's own", async () => {
    const { map } = mapOfBuild((await readMapping(mapping().split("\n"))) as never);
    expect((map.r8.places as string[]).filter((p) => p.endsWith("\t1")).map((p) => p.split("\t").slice(0, 2).join(" "))).toEqual(expect.arrayContaining(["dev.harbor.Booking dev/harbor/Clinic.kt", "dev.harbor.Clinic "]));
  });
});

describe("genclass symbols, Android: the build", () => {
  const sent: { name: string; map: { debugId: string } }[] = [];
  const send = async (dir: string) => {
    sent.length = 0;
    const go = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? go(join(d, e.name)) : sent.push({ name: e.name, map: JSON.parse(readFileSync(join(d, e.name), "utf8")) });
    };
    go(dir);
    return 0;
  };
  it("finds every release build of the project, the newest first, on any computer", async () => {
    const dir = project();
    const paid = join(dir, "app/build/outputs/mapping/paidRelease");
    mkdirSync(paid, { recursive: true });
    writeFileSync(join(paid, "mapping.txt"), mapping("ab12".repeat(16)));
    utimesSync(join(paid, "mapping.txt"), 1, 1);
    expect(findMappings(dir).map((p) => p.split("/").at(-2))).toEqual(["release", "paidRelease"]);
    expect(await symbols({ cwd: dir }, { send, platform: "linux" })).toBe(0);
    expect(sent.map((s) => s.map.debugId).sort()).toEqual(["ab12ab12-ab12-ab12-ab12-ab12ab12ab12", "e9e28016-d783-ebf5-b5aa-edfe9f0fab38"]);
    expect(sent.every((s) => s.name === "classes.dex.map")).toBe(true);
  });
  it("leaves out a build that is none and sends the others", async () => {
    const dir = project();
    const odd = join(dir, "app/build/outputs/mapping/oddRelease");
    mkdirSync(odd, { recursive: true });
    writeFileSync(join(odd, "mapping.txt"), mapping().replace(/^# pg_map_id.*\n/m, "").replace("# compiler: R8", "# compiler: D8"));
    expect(await symbols({ cwd: dir }, { send, platform: "linux" })).toBe(0);
    expect(sent).toHaveLength(1);
    expect(say.err).toMatch(/oddRelease.mapping\.txt is left out: mapping\.txt has no pg_map_id/);
    // by itself it is what the command was asked for
    expect(await symbols({ cwd: dir, words: ["app/build/outputs/mapping/oddRelease"] }, { send, platform: "linux" })).toBe(1);
  });
  it("takes a build by its file or its folder", async () => {
    const dir = project();
    for (const w of ["app/build/outputs/mapping/release/mapping.txt", "app/build/outputs/mapping/release", "app"]) {
      sent.length = 0;
      expect(await symbols({ cwd: dir, words: [w] }, { send, platform: "win32" })).toBe(0);
      expect(sent).toHaveLength(1);
    }
    expect(isMapping(join(dir, "settings.gradle.kts"))).toBe(false);
  });
  it("says what to do when there is no build", async () => {
    const dir = project();
    rmSync(join(dir, "app/build"), { recursive: true });
    expect(await symbols({ cwd: dir }, { send, platform: "linux" })).toBe(1);
    expect(say.err).toContain("./gradlew assembleRelease");
    const empty = mkdtempSync(join(tmpdir(), "genclass-android-"));
    dirs.push(empty);
    expect(await symbols({ cwd: empty }, { send, platform: "linux" })).toBe(1);
    expect(say.err).toContain("no build found here");
  });
});
