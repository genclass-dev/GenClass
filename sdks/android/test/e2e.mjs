#!/usr/bin/env node
// The whole way, on this machine: the example's release build, renamed and shrunk as the stores get it, its names sent
// with `genclass symbols`, each way to end on a phone, and what the collector (telemetry-worker, this checkout's own
// code) makes of them. Nothing leaves the machine. Needs the Android SDK, one running emulator or connected phone, a JDK
// of 17 or later (JAVA_HOME), and `npm ci` at the repository's root.
//
//   [BUILD=debug] node sdks/android/test/e2e.mjs [case ...]

import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const KIT = fileURLToPath(new URL("..", import.meta.url));
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const SDK = process.env.ANDROID_HOME ?? join(homedir(), "Library/Android/sdk");
const APP = "dev.genclass.harbor";
const PORT = 8797;
const say = (s) => process.stdout.write(`${s}\n`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync(join(SDK, "platform-tools/adb"), a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 2 ** 26 });

const phones = adb("devices").split("\n").filter((l) => /\tdevice$/.test(l));
if (phones.length !== 1 && !process.env.ANDROID_SERIAL) throw new Error(`one phone, please: ${phones.length} connected (or name one in ANDROID_SERIAL)`);

/** A debug build keeps its names: the same checks pass without sending any. */
const BUILD = process.env.BUILD === "debug" ? "debug" : "release";
say(`building for ${BUILD}`);
execFileSync("./gradlew", [`:harbor:assemble${BUILD === "debug" ? "Debug" : "Release"}`, "-q"], { cwd: KIT, stdio: ["ignore", "ignore", "inherit"] });
const server = spawn("node", [at("../../apple/Example/serve.mjs"), "20"], { env: { ...process.env, PORT: String(PORT), NODE_NO_WARNINGS: "1" }, stdio: ["ignore", "pipe", "inherit"] });
const { secret } = JSON.parse(await new Promise((ok, no) => (server.stdout.once("data", (d) => ok(String(d))), server.once("exit", () => no(new Error("the server did not start"))))));
// a connection the server closed in the meantime is asked again, once
const get = (p) => [0, 1].reduce((before) => before.catch(() => fetch(`http://127.0.0.1:${PORT}/harbor/${p}`, { headers: { connection: "close" } })), Promise.reject());
// the example talks to port 8798 of the phone itself
adb("reverse", "tcp:8798", `tcp:${PORT}`);
adb("install", "-r", join(KIT, `harbor/build/outputs/apk/${BUILD}/harbor-${BUILD}.apk`));
const quiet = adb("shell", "settings", "get", "global", "hide_error_dialogs").trim();
// Android closes a frozen app by itself then, as it does when the person presses "Close app"
adb("shell", "settings", "put", "global", "hide_error_dialogs", "1");
adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
adb("shell", "wm", "dismiss-keyguard");

const bad = [];
const check = (what, is, want) => {
  const ok = want instanceof RegExp ? want.test(String(is)) : is === want;
  say(`  ${ok ? "ok " : "NO "} ${what}: ${is}`);
  if (!ok) bad.push(what);
};
const source = ["Clinic.kt", "MainActivity.kt"].map((f) => [f, readFileSync(join(KIT, "harbor/src/main/java/dev/genclass/harbor", f), "utf8").split("\n")]);
const lineOf = (text) => source.flatMap(([f, l]) => (l.some((x) => x.includes(text)) ? [`${f}:${l.findIndex((x) => x.includes(text)) + 1}`] : []))[0];
const alive = () => {
  try {
    return adb("shell", "pidof", APP).trim() !== "";
  } catch {
    return false;
  }
};
const start = (how) => adb("shell", "am", "start", "-W", "-n", `${APP}/.MainActivity`, ...(how ? ["--es", "end", how] : []));
const first = async (test, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(250)) {
    // a connection the server just closed is asked again
    const x = await Promise.resolve().then(test).catch(() => null);
    if (x) return x;
  }
  return null;
};
const issue = (type) => async () => {
  const s = await (await get("state")).json();
  const e = s.events.find((x) => type.test(x.type));
  return e ? { e, i: s.issues.find((x) => x.title === e.type) ?? s.issues[0] } : null;
};

// what happens, the name it gets, its words, and the text on the line of the app's own code it is about
const cases = {
  null: [/^NullPointerException$/, "A value was null where the code needs one", "val photo = b.photo!!"],
  index: [/^\w*IndexOutOfBoundsException$/, "Index 4 out of bounds for length 3", '"index" ->'],
  state: [/^IllegalStateException$/, "the clinic is closed", '"state" ->'],
  own: [/^NoSlot$/, "no slot today", '"own" ->'],
  overflow: [/^StackOverflowError$/, "A function kept calling itself until the memory for calls ran out", "fun again"],
  thread: [/^NullPointerException$/, "A value was null where the code needs one", "val photo = b.photo!!"],
  early: [/^IllegalStateException$/, "crashed while it opened", '"early" ->'],
  native: [/^Bad memory access$/, /./, null],
  freeze: [/^App freeze$/, "The screen froze and Android closed the app", "n++"],
  gaveup: [/^App freeze$/, "The screen froze and the person closed the app", "n++"],
};
// what a person presses, and what is reported while the app goes on
const presses = {
  confirm: ["Confirm the first booking", /^RequestFailed$/, "POST /harbor/bookings/:id/confirm answered 500", null],
  move: ["Move the first booking", /^NoSlot$/, "no slot after 09:30", "throw NoSlot"],
  export: ["Export the week", /^Screen froze$/, /^The screen did not respond for [34] seconds$/, "n++"],
};
const press = async (text) => {
  const node = await first(() => {
    adb("shell", "uiautomator", "dump", "/sdcard/ui.xml");
    return new RegExp(`text="${text}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`).exec(adb("shell", "cat", "/sdcard/ui.xml"));
  }, 15_000);
  if (!node) throw new Error(`no "${text}" on the screen`);
  const [x1, y1, x2, y2] = node.slice(1).map(Number);
  adb("shell", "input", "tap", String((x1 + x2) >> 1), String((y1 + y2) >> 1));
};
const only = process.argv.slice(2);
const reached = (yes) => (yes ? adb("reverse", "tcp:8798", `tcp:${PORT}`) : adb("reverse", "--remove", "tcp:8798"));
const events = async (type) => (await (await get("state")).json()).events.filter((e) => type.test(e.type)).length;
const NPE = /^NullPointerException$/;
const crash = async () => {
  start("null");
  check("the app ended", !!(await first(() => !alive(), 25_000)), true);
};
// what must hold whatever happens to the phone, the network and the process
const lives = {
  /** Nobody can be reached for two starts: the crash is kept, and arrives once. */
  offline: async () => {
    reached(false);
    await crash();
    start();
    await wait(4000);
    adb("shell", "am", "force-stop", APP);
    check("nothing arrived", await events(NPE), 0);
    reached(true);
    start();
    check("the crash arrived", !!(await first(issue(NPE), 40_000)), true);
    await wait(3000);
    check("once", await events(NPE), 1);
  },
  /** The server is there and cannot take anything: the kit waits as long as it was told to. */
  refused: async () => {
    await get("refuse?503");
    await crash();
    start();
    await wait(8000);
    const tries = (await (await get("raw")).json()).filter((r) => r.refused).length;
    check("asked again, not in a loop", tries >= 1 && tries <= 4, true);
    await get("refuse?0");
    check("the crash arrived", !!(await first(issue(NPE), 40_000)), true);
    await wait(3000);
    check("once", await events(NPE), 1);
  },
  /** Android ends an app nobody looks at, or the person swipes it away: no crash, and nothing to report. */
  killed: async () => {
    start();
    await wait(3000);
    adb("shell", "input", "keyevent", "KEYCODE_HOME");
    await wait(2000);
    adb("shell", "am", "kill", APP);
    check("the app ended", !!(await first(() => !alive(), 10_000)), true);
    start();
    await wait(3000);
    adb("shell", "am", "force-stop", APP);
    start();
    await wait(7000);
    check("nothing to report", await events(/./), 0);
    const said = (await (await get("raw")).json()).flatMap((r) => JSON.parse(r.body).sessions ?? []).map((s) => s.status);
    check("no visit ended badly", said.every((s) => s === "ok" || s === "exited"), true);
  },
  /** The app is updated between the crash and the next start. */
  updated: async () => {
    await crash();
    adb("install", "-r", join(KIT, `harbor/build/outputs/apk/${BUILD}/harbor-${BUILD}.apk`));
    start();
    check("the crash arrived", !!(await first(issue(NPE), 20_000)), true);
  },
  /** Exceptions of the system quote what they were given. The bytes that left the phone are searched, not the dashboard. */
  typed: async () => {
    start("typed");
    check("errors arrived", !!(await first(async () => (await events(/./)) >= 8, 20_000)), true);
    await wait(2000);
    const sent = (await (await get("raw")).json()).map((r) => r.body).join("\n");
    for (const m of new Set(sent.match(/"message":"(?:[^"\\]|\\.)*"/g) ?? [])) say(`       ${m}`);
    check("what was typed stayed on the phone", /mara|lindqvist/i.test(sent), false);
  },
};
/** The issue is what it should be, at the line it should be. */
const look = (got, message, text) => {
  check("words", got.i.message, message);
  const f = (got.e.frames ?? []).findLast((x) => x.app);
  if (text) check("place", `${f?.file?.split("/").pop()}:${f?.line}`, lineOf(text));
  for (const x of (got.e.frames ?? []).slice(-4)) say(`       ${x.app ? "*" : " "} ${x.fn}  ${x.file ?? ""}${x.line ? `:${x.line}` : ""}`);
};
try {
  if (BUILD === "release") {
    const up = spawn("node", [at("../../../packages/cli/src/main.mjs"), "symbols"], { cwd: KIT, env: { ...process.env, GENCLASS_SECRET_KEY: secret, GENCLASS_HOST: `http://127.0.0.1:${PORT}`, NO_COLOR: "1" } });
    let out = "";
    up.stdout.on("data", (d) => (out += d));
    up.stderr.on("data", (d) => (out += d));
    const code = await new Promise((r) => up.on("close", r));
    say(out.trim());
    check("names sent", code, 0);
  }
  for (const [how, [type, message, text]] of Object.entries(cases)) {
    if (only.length && !only.includes(how)) continue;
    say(how);
    adb("shell", "am", "force-stop", APP);
    adb("shell", "pm", "clear", APP);
    await get("forget");
    start(how === "gaveup" ? "freeze" : how);
    if (how === "freeze" || how === "gaveup") {
      await wait(how === "freeze" ? 3500 : 6000);
      // Android only notices when somebody touches the screen
      if (how === "freeze") adb("shell", "input", "tap", "500", "1200");
      else adb("shell", "am", "force-stop", APP);
    }
    check("the app ended", !!(await first(() => !alive(), 25_000)), true);
    start(how === "early" ? how : undefined);
    const got = await first(issue(type), 20_000);
    check("name", got?.e.type, type);
    if (!got) {
      say(JSON.stringify(await (await get("state")).json()).slice(0, 600));
      continue;
    }
    look(got, message, text);
  }
  for (const [what, [button, type, message, text]] of Object.entries(presses)) {
    if (only.length && !only.includes(what)) continue;
    say(what);
    adb("shell", "am", "force-stop", APP);
    await get("forget");
    start();
    await press(button);
    const got = await first(issue(type), 20_000);
    check("name", got?.e.type, type);
    if (got) look(got, message, text);
    check("the app goes on", alive(), true);
  }
  for (const [what, run] of Object.entries(lives)) {
    if (only.length && !only.includes(what)) continue;
    say(what);
    adb("shell", "am", "force-stop", APP);
    adb("shell", "pm", "clear", APP);
    await get("forget");
    try {
      await run();
    } finally {
      reached(true);
      await get("refuse?0");
    }
  }
} finally {
  if (quiet === "null") adb("shell", "settings", "delete", "global", "hide_error_dialogs");
  else adb("shell", "settings", "put", "global", "hide_error_dialogs", quiet);
  adb("shell", "am", "force-stop", APP);
  adb("reverse", "--remove", "tcp:8798");
  server.kill();
}
say(bad.length ? `${bad.length} wrong` : "all right");
process.exit(bad.length ? 1 : 0);
