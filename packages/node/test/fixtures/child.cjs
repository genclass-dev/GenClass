// A child process for the crash and exit tests. The same file runs with and without the SDK (WITH_SDK), so what
// Node prints and the exit code can be compared byte for byte. MODE picks what the process does.
"use strict";
const http = require("node:http");
const sdk = process.env.WITH_SDK ? require("../../dist/index.cjs") : null;
if (sdk) sdk.init({ crashFlushMs: Number(process.env.CRASH_MS || 1500), checks: process.env.CHECKS === "1", tracesSampleRate: 1 });
const mode = process.env.MODE;

if (mode === "throw") {
  throw new Error("boom at top level");
}

if (mode === "reject") {
  Promise.reject(new TypeError("rejected at top level"));
}

if (mode === "request") {
  const server = http.createServer(async (req, res) => {
    await new Promise((r) => setTimeout(r, 5));
    throw new RangeError(`handler failed for ${req.url}`);
  });
  server.listen(0, "127.0.0.1", () => {
    http.get(`http://127.0.0.1:${server.address().port}/boom/123?secret=x`).on("error", () => undefined);
  });
}

if (mode === "idle") {
  // nothing to do: the process must end at once, SDK or not
}

if (mode === "captured") {
  if (sdk) sdk.captureException(new Error("captured, then the process ends by itself"));
}

if (mode === "exit") {
  if (sdk) sdk.captureException(new Error("captured, then process.exit"));
  process.exit(3);
}

if (mode === "cron") {
  const job = () => new Promise((r) => setTimeout(() => r("done"), 20));
  (sdk ? sdk.withMonitor("nightly-export", job) : job()).then((v) => process.stdout.write(`${v}\n`));
}

// The app's own handlers, added after `init`. "...-exit": the handler writes the error and ends the process at once,
// as Node's documentation suggests. "...-stays": the handler keeps the process running; with HOLD it is killed
// (SIGKILL, so no exit handler runs) that many milliseconds later, else it ends by itself.
const fail = (reject, what) =>
  setTimeout(() => {
    if (reject) Promise.reject(new TypeError(`rejected in a timer, ${what}`));
    else throw new Error(`thrown in a timer, ${what}`);
  }, 5);
const exitOn = (event) =>
  process.on(event, (err) => {
    process.stderr.write(`app's ${event} handler: ${err.message}\n`);
    process.exit(1);
  });
const hold = () => {
  if (process.env.HOLD) setTimeout(() => process.kill(process.pid, "SIGKILL"), Number(process.env.HOLD));
};

if (mode === "handler-exit") {
  exitOn("uncaughtException");
  fail(false, "the app's handler exits");
}

if (mode === "handler-exit-reject") {
  exitOn("uncaughtException");
  fail(true, "the app's handler exits");
}

if (mode === "rejection-handler-exit") {
  exitOn("unhandledRejection");
  fail(true, "the app's handler exits");
}

if (mode === "handler-stays") {
  process.on("uncaughtException", () => undefined);
  fail(false, "the app's handler stays");
  hold();
}

if (mode === "rejection-handler-stays") {
  process.on("unhandledRejection", () => undefined);
  fail(true, "the app's handler stays");
  hold();
}

// A common way to make every rejection crash: the app's listener throws it again.
if (mode === "rejection-handler-rethrows") {
  process.on("unhandledRejection", (reason) => {
    throw reason;
  });
  fail(true, "the app's listener throws it again");
}

// A line written in the app's own `beforeExit` listener, each time Node emits it.
if (mode === "logs-before-exit") {
  let n = 0;
  if (sdk) sdk.logger.info("started");
  process.on("beforeExit", () => {
    n++;
    if (sdk) sdk.logger.info(`beforeExit ${n}`);
  });
  process.on("exit", () => process.stdout.write(`beforeExit ran ${n} time(s)\n`));
}

// The app's own `beforeExit` listener starts work once: the loop turns, and Node emits `beforeExit` again.
if (mode === "cleanup-before-exit") {
  let n = 0;
  if (sdk) sdk.captureException(new Error("held at the first beforeExit"));
  process.on("beforeExit", () => {
    if (++n > 1) return;
    setTimeout(() => {
      if (sdk) sdk.captureException(new Error("failed while cleaning up"));
    }, 20);
  });
  process.on("exit", () => process.stdout.write(`beforeExit ran ${n} time(s)\n`));
}
