// An Android app's names (src/platform/r8.ts): how a function and an exception are written for people, and a crash of a
// renamed build before it is grouped and after its map came late. What a map holds and how R8's rules are followed is
// tested where the map is made: packages/cli/test/symbols-android.test.ts.
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { handle } from "../src/collector.js";
import { resetTokenCache } from "../src/dashboard.js";
import { fingerprintOf } from "../src/platform/issues.js";
import { readIngest } from "../src/platform/model.js";
import { r8Of, retitle, shortJavaName } from "../src/platform/r8.js";
import { clearSourceMapCache, parseSourceMap, putSourceMap, resolveNative, symbolicate } from "../src/platform/sourcemaps.js";
import { call, createApp, now, ORIGIN, resetClock, setNow, setup, signedIn } from "./account-helpers.js";
import { d1 } from "./d1.js";

const TOKEN = "gc_aaaaaaaaaaaaaaaaaaaaaa";
const T0 = new Date("2026-12-29T12:00:00Z");
const ID = "e9e28016-d783-ebf5-b5aa-edfe9f0fab38";
const places = ["dev.harbor.Clinic\tdev/harbor/Clinic.kt\t1", "dev.harbor.NoSlot\tdev/harbor/Clinic.kt\t1", "androidx.compose.Clickable\tandroidx/compose/Clickable.kt\t"];
const map = (debugId = ID, line = 27) => ({
  version: 3, file: "classes.dex", debugId, x_genclass: "r8", sources: [], names: [], mappings: "",
  r8: { places, classes: ["a.b\t0\t.c photo\ta 1 9 - saveCard:" + line + "\tb 10 12 - open$lambda$0:40", "c1\t2\trun 1 4 - 0#open$lambda$0:40 onClick:88", "d\t1\t<init> 1 2 - <init>:16"].join("\n") },
});
const bucket = () => {
  const store = new Map<string, Uint8Array>();
  return {
    put: async (k: string, v: unknown) => void store.set(k, new Uint8Array(v as Uint8Array)),
    get: async (k: string) => (store.has(k) ? { arrayBuffer: async () => store.get(k)!.slice().buffer } : null),
    delete: async () => {},
  } as never;
};
const body = (error: Record<string, unknown> = {}, sdk = "genclass-android/0.1.0") =>
  readIngest(
    {
      schema: "genclass-ingest/1", source: "other", sdk, platform: "android", release: "Harbor@2.4.0+118",
      errors: [{
        type: "d", message: "no slot", level: "fatal", handled: false, ts: T0.getTime(),
        frames: [{ fn: "android.os.Handler.dispatchMessage", file: "android/os/Handler.java", line: 107 }, { fn: "c1.run", file: "classes.dex", line: 2, app: true }, { fn: "a.b.a", file: "classes.dex", line: 5, app: true }],
        debugIds: { "classes.dex": ID }, ...error,
      }],
    },
    T0.getTime(),
  )!;
let sql: ReturnType<typeof d1>;
beforeEach(() => {
  clearSourceMapCache();
  sql = d1();
});

describe("Android names as people write them", () => {
  it.each([
    ["dev.harbor.Clinic.saveCard", "Clinic.saveCard"],
    ["dev.harbor.Clinic$confirm$status$1.invokeSuspend", "Clinic.confirm"],
    ["dev.harbor.Clinic$Photos.save", "Clinic.Photos.save"],
    ["dev.harbor.Clinic$Companion.of", "Clinic.Companion.of"],
    ["dev.harbor.MainActivityKt.Bookings$lambda$3$0", "Bookings"],
    ["dev.harbor.MainActivityKt$Bookings$4$1$1.invokeSuspend", "Bookings"],
    ["dev.harbor.MainActivity.onCreate$lambda$0", "MainActivity.onCreate"],
    ["dev.harbor.MainActivity.lambda$onCreate$0", "MainActivity.onCreate"],
    ["dev.harbor.Clinic.saveCard$default", "Clinic.saveCard"],
    ["dev.harbor.Clinic.access$load", "Clinic.load"],
    ["dev.harbor.Clinic$1.run", "Clinic.run"],
    ["dev.harbor.Booking.<init>", "Booking"],
    ["androidx.compose.material3.TextKt.Text--4IGK_g", "Text"],
    ["main", "main"],
  ])("%s", (fn, want) => expect(shortJavaName(fn)).toBe(want));

  it("shortens what Android says about a missing value and an index", () => {
    const say = (m: string) => retitle("java.lang.NullPointerException", m).message;
    expect(say("Attempt to invoke virtual method 'int java.lang.String.length()' on a null object reference")).toBe("String.length() was called on a value that is null");
    expect(say("Attempt to read from field 'java.lang.String dev.harbor.Booking.name' on a null object reference in method 'void a.b.c()'")).toBe("Booking.name was read on a value that is null");
    expect(say("Attempt to write to field 'int dev.harbor.Booking.id' on a null object reference")).toBe("Booking.id was set on a value that is null");
    expect(retitle("ArrayIndexOutOfBoundsException", "length=3; index=4").message).toBe("Index 4 out of bounds for length 3");
    expect(retitle("Screen froze", null)).toEqual({ type: "Screen froze", message: null });
  });
  it("gives the names inside a message back", () => {
    const r8 = r8Of(map().r8);
    if (typeof r8 === "string") throw new Error(r8);
    expect(retitle("d", "Attempt to invoke interface method 'java.lang.Object a.b.a(int)' on a null object reference", r8)).toEqual({ type: "NoSlot", message: "Clinic.saveCard() was called on a value that is null" });
    expect(retitle("java.lang.ClassCastException", "d cannot be cast to a.b", r8)).toEqual({ type: "ClassCastException", message: "NoSlot cannot be cast to Clinic" });
    expect(retitle("X", "Attempt to read from field 'int a.b.c' on a null object reference", r8).message).toBe("Clinic.photo was read on a value that is null");
  });
});

describe("a crash of a renamed Android build", () => {
  const upload = (b: never, debugId?: string, line?: number) => putSourceMap(sql.api, b, TOKEN, { map: new Uint8Array(gzipSync(JSON.stringify(map(debugId, line)))) }, T0);

  it("has its names, files and lines before it is grouped, the same issue in every build", async () => {
    const b = bucket();
    expect(await upload(b)).toMatchObject({ ok: true });
    const e = (await resolveNative(sql.api, b, TOKEN, body(), T0)).errors[0]!;
    expect(e).toMatchObject({ type: "NoSlot", message: "no slot" });
    expect(e.frames).toEqual([
      { fn: "Handler.dispatchMessage", file: "android/os/Handler.java", line: 107 },
      { fn: "Clickable.onClick", file: "androidx/compose/Clickable.kt", line: 88 },
      { fn: "Clinic.open", file: "dev/harbor/Clinic.kt", line: 40, app: true },
      { fn: "Clinic.saveCard", file: "dev/harbor/Clinic.kt", line: 27, app: true },
    ]);
    const next = "ab12ab12-ab12-ab12-ab12-ab12ab12ab12";
    await upload(b, next, 31);
    const n = (await resolveNative(sql.api, b, TOKEN, body({ debugIds: { "classes.dex": next } }), T0)).errors[0]!;
    expect(n.frames.at(-1)!.line).toBe(31);
    expect(fingerprintOf(n).key).toBe(fingerprintOf(e).key);
    // and the same as in a build that keeps its names
    const plain = body({ type: "NoSlot", debugIds: undefined, frames: [{ fn: "dev.harbor.MainActivity$$ExternalSyntheticLambda2.run", app: true }, { fn: "dev.harbor.Clinic.saveCard", file: "dev/harbor/Clinic.kt", line: 27, app: true }] });
    const p = (await resolveNative(sql.api, b, TOKEN, plain, T0)).errors[0]!;
    expect(fingerprintOf(p).key).toBe(fingerprintOf(e).key);
    // without the class the compiler made for a lambda
    expect(p.frames).toHaveLength(1);
  });
  it("keeps the build's names until its map is there, and is readable from then on", async () => {
    const b = bucket();
    const e = (await resolveNative(sql.api, b, TOKEN, body(), T0)).errors[0]!;
    expect(e.type).toBe("d");
    expect(e.frames.map((f) => f.fn)).toEqual(["Handler.dispatchMessage", "c1.run", "a.b.a"]);
    await upload(b);
    const r = await symbolicate(sql.api, b, TOKEN, e.frames, { debugIds: e.debugIds!, type: e.type }, T0);
    expect(r.frames.map((f) => f.fn)).toEqual(["Handler.dispatchMessage", "Clickable.onClick", "Clinic.open", "Clinic.saveCard"]);
    expect(retitle(e.type, e.message, r.names)).toEqual({ type: "NoSlot", message: "no slot" });
  });
  it("opens with its real name and place when its map came after it", async () => {
    resetClock();
    resetTokenCache();
    setNow(T0);
    const { env } = setup();
    const s = await signedIn(env);
    const app = await createApp(env, s.cookie, "Harbor");
    const raw = { schema: "genclass-ingest/1", source: "other", sdk: "genclass-android/0.1.0", platform: "android", release: "Harbor@2.4.0+118", errors: [{ type: "d", message: "no slot", level: "fatal", handled: false, ts: T0.getTime(), frames: [{ fn: "a.b.a", file: "classes.dex", line: 5, app: true }], debugIds: { "classes.dex": ID } }] };
    const sent = await handle(new Request(`${ORIGIN}/v1/ingest`, { method: "POST", body: JSON.stringify(raw), headers: { "content-type": "application/json", authorization: `Bearer ${app.token}` } }), env, { now });
    expect(sent.status).toBe(202);
    const open = async (path: string) => {
      const r = await call(env, "GET", `/api/account/projects/${app.id}/platform/${path}`, { cookie: s.cookie });
      expect([path, r.status]).toEqual([path, 200]);
      return (await r.json()) as any;
    };
    // one crash is one issue, also on the first read, which carries the older `errors` table over
    const { issues } = await open("issues");
    expect(issues).toHaveLength(1);
    const { id } = issues[0];
    expect((await open(`issues/${id}`)).issue.title).toBe("d");
    expect(await putSourceMap(env.DB as never, env.BUCKET as never, app.token, { map: new Uint8Array(gzipSync(JSON.stringify(map()))) }, T0)).toMatchObject({ ok: true });
    clearSourceMapCache();
    const late = await open(`issues/${id}`);
    expect(late.issue.title).toBe("NoSlot");
    expect(late.issue).not.toHaveProperty("type");
    expect(late.frames.at(-1)).toMatchObject({ fn: "Clinic.saveCard", line: 27 });
  });
  it("keeps two builds apart while their maps are not there, but only by a name the build made up", async () => {
    const other = "ab12ab12-ab12-ab12-ab12-ab12ab12ab12";
    const key = async (error: Record<string, unknown>) => fingerprintOf((await resolveNative(sql.api, bucket(), TOKEN, body(error), T0)).errors[0]!).key;
    expect(await key({})).not.toBe(await key({ debugIds: { "classes.dex": other } }));
    expect(await key({})).toBe(await key({}));
    const frames = [{ fn: "dev.harbor.MainActivity.onCreate", file: "classes.dex", line: 2, app: true }];
    expect(await key({ frames })).toBe(await key({ frames, debugIds: { "classes.dex": other } }));
    expect((await resolveNative(sql.api, bucket(), TOKEN, body({ fingerprint: ["mine"] }), T0)).errors[0]!.fingerprint).toEqual(["mine"]);
  });
  it("reads a very large map once for all the errors of a report", async () => {
    const b = bucket() as { get: (k: string) => Promise<unknown> };
    const big = map();
    const more = (n: number) => `\ne\t2${"\tq 1 9 - aMethodOfALibraryWithALongName:27".repeat(n)}`;
    // more than the memory has room for
    const larger = map();
    larger.r8.classes += more(450_000);
    expect(await putSourceMap(sql.api, b as never, TOKEN, { map: new Uint8Array(gzipSync(JSON.stringify(larger))) }, T0)).toEqual({ ok: false, error: "the names of an Android build are over 16 MiB" });
    big.r8.classes += more(300_000);
    expect(JSON.stringify(big).length).toBeGreaterThan(8 * 1024 * 1024);
    expect(await putSourceMap(sql.api, b as never, TOKEN, { map: new Uint8Array(gzipSync(JSON.stringify(big))) }, T0)).toMatchObject({ ok: true });
    clearSourceMapCache();
    let reads = 0;
    const counted = { ...b, get: (k: string) => (reads++, b.get(k)) } as never;
    const one = body();
    const r = await resolveNative(sql.api, counted, TOKEN, { ...one, errors: Array.from({ length: 5 }, () => one.errors[0]!) }, T0);
    expect(r.errors.map((e) => e.type)).toEqual(Array(5).fill("NoSlot"));
    expect(reads).toBe(1);
    // errors that name one build after another, as no phone does: not one read for each
    const other = "ab12ab12-ab12-ab12-ab12-ab12ab12ab12";
    expect(await putSourceMap(sql.api, b as never, TOKEN, { map: new Uint8Array(gzipSync(JSON.stringify({ ...big, debugId: other }))) }, T0)).toMatchObject({ ok: true });
    clearSourceMapCache();
    reads = 0;
    const two = body({ debugIds: { "classes.dex": other } }).errors[0]!;
    await resolveNative(sql.api, counted, TOKEN, { ...one, errors: Array.from({ length: 20 }, (_, i) => (i % 2 ? two : one.errors[0]!)) }, T0);
    expect(reads).toBe(3);
  });
  it("is not kept busy by a map made to be slow", () => {
    const at = (classes: string) => {
      const x = r8Of({ places, classes });
      if (typeof x === "string") throw new Error(x);
      const from = performance.now();
      const r = x.frames(Array.from({ length: 50 }, () => ({ fn: "a.b.a", line: 3 })));
      return { r, ms: performance.now() - from };
    };
    // thousands of functions in one place, a class of ten megabytes, and one with endless ways to be called
    for (const c of [`a.b\t0\ta 1 9 -${" c:1".repeat(400_000)}`, `a.b\t0${"\tz 1 9 - c:1".repeat(800_000)}\ta 1 9 - saveCard:27`, `a.b\t0${"\ta 1 9 - c:1".repeat(800_000)}`]) expect(at(c).ms).toBeLessThan(1500);
    expect(at(`a.b\t0${"\tz 1 9 - c:1".repeat(1000)}\ta 1 9 - saveCard:27`).r[0]).toEqual([{ cls: "dev.harbor.Clinic", method: "saveCard", file: "dev/harbor/Clinic.kt", line: 27, app: true }]);
  });
  it("cuts no long name in half before it was looked up, and keeps every stored name short", async () => {
    const pkg = `com.${"verylongcompanyname.".repeat(6)}`;
    const e = (await resolveNative(sql.api, bucket(), TOKEN, body({ type: `${pkg}Broken`, debugIds: undefined, frames: [{ fn: `${pkg}Clinic.saveCard`, line: 3 }] }), T0)).errors[0]!;
    expect([e.type, e.frames[0]!.fn]).toEqual(["Broken", "Clinic.saveCard"]);
    // no other SDK may send such names
    expect(body({ type: `${pkg}Broken` }, "genclass-node/1.0.0").errors[0]!.type.length).toBe(60);
  });
  it("leaves the name of a request and of native code alone", async () => {
    const e = (await resolveNative(sql.api, bucket(), TOKEN, body({ type: "RequestFailed", debugIds: undefined, frames: [{ fn: "POST /v1.2/bookings/:id" }, { fn: "std::__1::vector<int>::at(unsigned long)", file: "libclinic.so" }] }), T0)).errors[0]!;
    expect(e.frames.map((f) => f.fn)).toEqual(["POST /v1.2/bookings/:id", "std::__1::vector<int>::at(unsigned long)"]);
  });
  it("refuses a map with no classes", () => {
    for (const r8 of [undefined, {}, { places: [], classes: "" }, { places: "x", classes: "a\t0" }]) expect(parseSourceMap(JSON.stringify({ ...map(), r8 }))).toEqual({ ok: false, error: "the map has no classes" });
  });
});
